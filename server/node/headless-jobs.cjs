const { randomUUID } = require('node:crypto');

// Durable orchestration independent of the browser. All conversation mutation
// is delegated to the owning storage queue/transaction, never another history.
function createCharacterJobs({ db, prepare, generate, commit, now = Date.now, leaseMs = 10 * 60_000 }) {
    db.exec(`CREATE TABLE IF NOT EXISTS character_jobs (
        id TEXT PRIMARY KEY, character_id TEXT NOT NULL, chat_id TEXT NOT NULL,
        state TEXT NOT NULL, revision TEXT, checkpoint TEXT, error_code TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    )`);
    for (const [column, type] of [['commit_attempts', 'INTEGER NOT NULL DEFAULT 0'], ['next_at', 'INTEGER NOT NULL DEFAULT 0']]) {
        if (!db.prepare('PRAGMA table_info(character_jobs)').all().some(item => item.name === column)) db.exec(`ALTER TABLE character_jobs ADD COLUMN ${column} ${type}`);
    }
    db.exec('CREATE TABLE IF NOT EXISTS proactive_leases (chat_key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)');
    const owner = 'character-job:' + randomUUID();
    const get = id => db.prepare('SELECT * FROM character_jobs WHERE id = ?').get(id);
    const publicJob = job => job && ({ id: job.id, characterId: job.character_id, chatId: job.chat_id, state: job.state, errorCode: job.error_code, createdAt: job.created_at, updatedAt: job.updated_at });
    function submit({ id = randomUUID(), characterId, chatId }) {
        if (![id, characterId, chatId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 256)) throw Error('INVALID_JOB');
        const previous = get(id);
        if (previous && (previous.character_id !== characterId || previous.chat_id !== chatId)) throw Error('JOB_ID_CONFLICT');
        db.prepare("INSERT OR IGNORE INTO character_jobs(id, character_id, chat_id, state, revision, checkpoint, error_code, created_at, updated_at) VALUES (?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?)").run(id, characterId, chatId, now(), now());
        return publicJob(get(id));
    }
    let running = false;
    async function tick() {
        if (running) return;
        running = true;
        try {
            const jobs = db.prepare("SELECT * FROM character_jobs WHERE state IN ('pending', 'prepared') AND next_at <= ? ORDER BY created_at LIMIT 5").all(now());
            for (const job of jobs) {
                // Use the scheduler's same chat lease so its decision/generation
                // cannot overlap a manually requested server turn.
                const key = JSON.stringify([job.character_id, job.chat_id]);
                const acquired = db.transaction(() => {
                    const lease = db.prepare('SELECT expires_at FROM proactive_leases WHERE chat_key = ?').get(key);
                    if (lease?.expires_at > now()) return false;
                    db.prepare('INSERT OR REPLACE INTO proactive_leases VALUES (?, ?, ?)').run(key, owner, now() + leaseMs);
                    return true;
                })();
                if (!acquired) continue;
                const heartbeat = setInterval(() => {
                    db.prepare('UPDATE proactive_leases SET expires_at = ? WHERE chat_key = ? AND owner = ?').run(now() + leaseMs, key, owner);
                }, Math.max(100, Math.floor(leaseMs / 3)));
                heartbeat.unref();
                try {
                    let snapshot;
                    let result;
                    if (job.state === 'prepared') result = JSON.parse(job.checkpoint);
                    else {
                        // prepare must acquire the same lease/revision guards as
                        // an ordinary user turn, and return an immutable snapshot.
                        snapshot = await prepare(job);
                        db.prepare("UPDATE character_jobs SET state = 'generating', revision = ?, updated_at = ? WHERE id = ?").run(snapshot.revision, now(), job.id);
                        result = await generate({ job, snapshot });
                        if (!get(job.id) || get(job.id).state === 'cancelled') continue;
                        const checkpoint = JSON.stringify(result);
                        if (!checkpoint || checkpoint.length > 64 * 1024 * 1024) throw Error('INVALID_RESULT');
                        db.prepare("UPDATE character_jobs SET state = 'prepared', checkpoint = ?, updated_at = ? WHERE id = ?").run(checkpoint, now(), job.id);
                    }
                    // commit owns its queue and SAME-DB transaction; callback
                    // must atomically commit history, memory, operation ID and
                    // notification work. Marking the job sent is part of it.
                    if (get(job.id)?.state !== 'prepared') continue;
                    const validateState = () => {
                        const lease = db.prepare('SELECT owner, expires_at FROM proactive_leases WHERE chat_key = ?').get(key);
                        if (get(job.id)?.state !== 'prepared' || lease?.owner !== owner || lease.expires_at <= now()) throw Error('CHAT_REVISION_CONFLICT');
                    };
                    validateState();
                    await commit({ job: get(job.id), result, operationId: job.id, validateState,
                        markCommitted: () => db.prepare("UPDATE character_jobs SET state = 'committed', checkpoint = NULL, error_code = NULL, updated_at = ? WHERE id = ?").run(now(), job.id) });
                } catch (error) {
                    const current = get(job.id);
                    if (!current || ['cancelled', 'committed'].includes(current.state)) continue;
                    const state = current.state === 'prepared' ? 'prepared' : current.state === 'generating' ? 'uncertain' : 'failed';
                    const code = ['CHAT_REVISION_CONFLICT', 'HEADLESS_UNSUPPORTED', 'CHAT_BUSY'].find(code => String(error?.message || '').startsWith(code)) || (state === 'uncertain' ? 'GENERATION_UNCERTAIN' : 'JOB_FAILED');
                    if (code === 'CHAT_REVISION_CONFLICT') {
                        db.prepare("UPDATE character_jobs SET state = 'cancelled', checkpoint = NULL, error_code = ?, updated_at = ? WHERE id = ?").run(code, now(), job.id);
                    } else if (state === 'prepared') {
                        const attempts = current.commit_attempts + 1;
                        db.prepare('UPDATE character_jobs SET state = ?, commit_attempts = ?, next_at = ?, error_code = ?, updated_at = ? WHERE id = ?')
                            .run(attempts >= 5 ? 'commit-failed' : 'prepared', attempts, now() + 1000 * 2 ** attempts, 'COMMIT_FAILED', now(), job.id);
                    } else db.prepare('UPDATE character_jobs SET state = ?, error_code = ?, updated_at = ? WHERE id = ?').run(state, code, now(), job.id);
                } finally {
                    clearInterval(heartbeat);
                    db.prepare('DELETE FROM proactive_leases WHERE chat_key = ? AND owner = ?').run(key, owner);
                }
            }
        } finally { running = false; }
    }
    // Recovery deliberately never repeats a provider call with unknown completion.
    function recover() { db.prepare("UPDATE character_jobs SET state = 'uncertain', error_code = 'GENERATION_INTERRUPTED', updated_at = ? WHERE state = 'generating'").run(now()); }
    function cancel(id) { db.prepare("UPDATE character_jobs SET state = 'cancelled', checkpoint = NULL, error_code = 'CANCELLED', updated_at = ? WHERE id = ? AND state != 'committed'").run(now(), id); }
    return { submit, tick, recover, cancel, get: id => publicJob(get(id)) };
}
module.exports = { createCharacterJobs };
