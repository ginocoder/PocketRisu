const { randomUUID } = require('node:crypto');

const DEFAULT_POLICY = Object.freeze({ timezone: 'UTC', quietStart: 22, quietEnd: 8, cooldownMs: 6 * 3600_000, inactivityMs: 30 * 60_000, dailyLimit: 2, unansweredLimit: 1 });
function localTime(now, timezone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(now)).map(p => [p.type, p.value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
function policyGate(context, policy, now) {
    if (!context || typeof context.active !== 'boolean' || !Number.isFinite(context.lastActivityAt) || context.lastActivityAt < 0) return 'invalid-context';
    const local = localTime(now, policy.timezone);
    const quiet = policy.quietStart !== policy.quietEnd && (policy.quietStart < policy.quietEnd
        ? local.hour >= policy.quietStart && local.hour < policy.quietEnd
        : local.hour >= policy.quietStart || local.hour < policy.quietEnd);
    if (quiet) return 'quiet-hours';
    if (context.active || now - context.lastActivityAt < policy.inactivityMs) return 'user-active';
    if (context.lastProactiveAt && now - context.lastProactiveAt < policy.cooldownMs) return 'cooldown';
    if ((context.sentToday || 0) >= policy.dailyLimit) return 'daily-limit';
    if ((context.unanswered || 0) >= policy.unansweredLimit) return 'unanswered';
    return null;
}
function validateDecision(value) {
    if (!value || typeof value.send !== 'boolean' || typeof value.reason !== 'string' || value.reason.length > 500 ||
        !['normal', 'high'].includes(value.priority)) throw Error('INVALID_DECISION');
    return { send: value.send, reason: value.reason, priority: value.priority };
}

// Generation is injected from the shared normal character pipeline. This module
// never assembles a replacement character prompt and never creates a user turn.
// commit must be synchronous, revision-checked, and write to this SAME SQLite
// connection; its message + memory + outbox changes share the event transaction.
function createProactivity({ db, pipeline, decide, loadContext, commit, now = Date.now, policy: configured = {}, leaseMs = 10 * 60_000 }) {
    const policy = { ...DEFAULT_POLICY, ...configured };
    localTime(now(), policy.timezone); // Reject invalid IANA zones at configuration.
    for (const name of ['quietStart', 'quietEnd']) if (!Number.isInteger(policy[name]) || policy[name] < 0 || policy[name] > 23) throw Error('INVALID_POLICY');
    for (const name of ['cooldownMs', 'inactivityMs', 'dailyLimit', 'unansweredLimit']) if (!Number.isFinite(policy[name]) || policy[name] < 0) throw Error('INVALID_POLICY');
    db.exec(`CREATE TABLE IF NOT EXISTS proactive_events (
        id TEXT PRIMARY KEY, character_id TEXT NOT NULL, chat_id TEXT NOT NULL,
        due_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL,
        reason_code TEXT, checkpoint TEXT, revision TEXT, updated_at INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS proactive_leases (
        chat_key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`);
    const owner = randomUUID();
    function schedule({ id, characterId, chatId, dueAt, expiresAt }) {
        if (![id, characterId, chatId].every(v => typeof v === 'string' && v.length > 0 && v.length <= 256) ||
            !Number.isFinite(dueAt) || !Number.isFinite(expiresAt) || expiresAt <= dueAt) throw Error('INVALID_EVENT');
        db.prepare(`INSERT OR IGNORE INTO proactive_events VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?)`)
            .run(id, characterId, chatId, dueAt, expiresAt, now());
    }
    function update(id, status, reason) {
        db.prepare("UPDATE proactive_events SET status = ?, reason_code = ?, checkpoint = CASE WHEN ? IN ('cancelled', 'declined', 'expired', 'blocked', 'uncertain', 'failed') THEN NULL ELSE checkpoint END, updated_at = ? WHERE id = ?").run(status, reason, status, now(), id);
    }
    function cancel(id) { db.prepare("UPDATE proactive_events SET status = 'cancelled', checkpoint = NULL, reason_code = 'cancelled', updated_at = ? WHERE id = ? AND status NOT IN ('sent', 'declined', 'expired')").run(now(), id); }
    const eventState = id => db.prepare('SELECT status FROM proactive_events WHERE id = ?').get(id)?.status;
    let running = false;
    async function tick() {
        if (running) return;
        running = true;
        try {
            const due = db.prepare("SELECT * FROM proactive_events WHERE status IN ('pending', 'prepared', 'deciding', 'generating') AND due_at <= ? ORDER BY due_at LIMIT 10").all(now());
            for (const event of due) {
                const key = JSON.stringify([event.character_id, event.chat_id]);
                const claimed = db.transaction(() => {
                    const lease = db.prepare('SELECT * FROM proactive_leases WHERE chat_key = ?').get(key);
                    if (lease && lease.expires_at > now()) return false;
                    db.prepare('INSERT OR REPLACE INTO proactive_leases VALUES (?, ?, ?)').run(key, owner, now() + leaseMs);
                    return true;
                })();
                if (!claimed) continue;
                const heartbeat = setInterval(() => {
                    db.prepare('UPDATE proactive_leases SET expires_at = ? WHERE chat_key = ? AND owner = ?').run(now() + leaseMs, key, owner);
                }, Math.max(100, Math.floor(leaseMs / 3)));
                heartbeat.unref();
                try {
                    if (event.expires_at <= now()) { update(event.id, 'expired', 'expired'); continue; }
                    // A crashed generation has unknown provider completion/cost.
                    // Never automatically generate it again.
                    if (event.status === 'generating') { update(event.id, 'uncertain', 'interrupted-generation'); continue; }
                    if (!pipeline || pipeline.kind !== 'shared-character-pipeline') {
                        update(event.id, 'blocked', 'shared-pipeline-unavailable'); continue;
                    }
                    const context = await loadContext(event, localTime(now(), policy.timezone).day);
                    if (context?.revision == null) { update(event.id, 'cancelled', 'missing-chat'); continue; }
                    const gate = policyGate(context, policy, now());
                    if (gate) {
                        // Deterministic suppression costs no inference. Re-evaluate
                        // later, within the original event's expiry window.
                        db.prepare("UPDATE proactive_events SET reason_code = ?, due_at = ?, updated_at = ? WHERE id = ?")
                            .run(gate, now() + 15 * 60_000, now(), event.id);
                        continue;
                    }
                    let result;
                    if (event.status === 'prepared') {
                        if (context.revision !== event.revision) { update(event.id, 'cancelled', 'stale-context'); continue; }
                        result = JSON.parse(event.checkpoint);
                    } else {
                        update(event.id, 'deciding', 'decision-started');
                        const decision = validateDecision(await decide({ event, context, now: now(), timezone: policy.timezone }));
                        if (eventState(event.id) === 'cancelled') continue;
                        if (!decision.send) { update(event.id, 'declined', 'model-no-send'); continue; }
                        const beforeGeneration = await loadContext(event, localTime(now(), policy.timezone).day);
                        if (beforeGeneration.revision !== context.revision || policyGate(beforeGeneration, policy, now()) || event.expires_at <= now()) {
                            update(event.id, 'cancelled', 'stale-context'); continue;
                        }
                        update(event.id, 'generating', 'generation-started');
                        result = await pipeline.generate({ event, context, decision, now: now(), timezone: policy.timezone });
                        // Bound serialized checkpoints; this includes memory changes,
                        // not a second permanent conversation history.
                        const encoded = JSON.stringify(result);
                        if (typeof encoded !== 'string' || encoded.length > 16 * 1024 * 1024) throw Error('INVALID_GENERATION');
                        if (eventState(event.id) === 'cancelled') continue;
                        db.prepare("UPDATE proactive_events SET status = 'prepared', checkpoint = ?, revision = ?, updated_at = ? WHERE id = ?")
                            .run(encoded, context.revision, now(), event.id);
                    }
                    const current = await loadContext(event, localTime(now(), policy.timezone).day);
                    if (current.revision !== context.revision || policyGate(current, policy, now()) || event.expires_at <= now()) {
                        update(event.id, 'cancelled', 'stale-context'); continue;
                    }
                    db.transaction(() => {
                        if (eventState(event.id) === 'cancelled') return;
                        const lease = db.prepare('SELECT owner, expires_at FROM proactive_leases WHERE chat_key = ?').get(key);
                        if (lease?.owner !== owner || lease.expires_at <= now()) throw Error('LEASE_LOST');
                        commit({ event, result, expectedRevision: context.revision, operationId: event.id, now: now() });
                        db.prepare("UPDATE proactive_events SET status = 'sent', reason_code = 'sent', checkpoint = NULL, updated_at = ? WHERE id = ?").run(now(), event.id);
                    })();
                } catch {
                    // Do not log prompts, raw model decisions, provider errors or
                    // checkpoints. A prepared result can retry commit independently.
                    const state = eventState(event.id);
                    if (state === 'generating') update(event.id, 'uncertain', 'generation-failed');
                    else if (state === 'deciding') update(event.id, 'failed', 'decision-failed');
                    else if (state === 'prepared') update(event.id, 'prepared', 'commit-failed');
                    else if (!['cancelled', 'sent'].includes(state)) update(event.id, 'failed', 'context-failed');
                } finally {
                    clearInterval(heartbeat);
                    db.prepare('DELETE FROM proactive_leases WHERE chat_key = ? AND owner = ?').run(key, owner);
                }
            }
        } finally { running = false; }
    }
    return { schedule, cancel, tick, policy };
}
module.exports = { DEFAULT_POLICY, localTime, policyGate, validateDecision, createProactivity };
