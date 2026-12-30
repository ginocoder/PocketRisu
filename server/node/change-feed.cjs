const { randomUUID } = require('node:crypto');
function createChangeFeed(db, { retention = 1000 } = {}) {
    db.exec(`CREATE TABLE IF NOT EXISTS state_change_meta (id INTEGER PRIMARY KEY CHECK(id = 1), epoch TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS state_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, character_id TEXT, chat_id TEXT, origin TEXT)`);
    db.prepare('INSERT OR IGNORE INTO state_change_meta VALUES (1, ?)').run(randomUUID());
    const cursor = () => ({ epoch: db.prepare('SELECT epoch FROM state_change_meta WHERE id = 1').get().epoch, sequence: db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM state_changes').get().n });
    function record({ kind = 'chat', characterId = null, chatId = null, origin = null }) {
        const result = db.prepare('INSERT INTO state_changes(kind, character_id, chat_id, origin) VALUES (?, ?, ?, ?)').run(kind, characterId, chatId, origin);
        db.prepare('DELETE FROM state_changes WHERE id <= ?').run(Number(result.lastInsertRowid) - retention);
    }
    function reset() { db.transaction(() => { db.prepare('UPDATE state_change_meta SET epoch = ? WHERE id = 1').run(randomUUID()); db.prepare('DELETE FROM state_changes').run(); })(); }
    function since(previous, origin = '') {
        const current = cursor();
        const earliest = db.prepare('SELECT MIN(id) AS n FROM state_changes').get().n;
        if (!previous || previous.epoch !== current.epoch || !Number.isSafeInteger(previous.sequence) || previous.sequence < 0 || previous.sequence > current.sequence || (earliest && previous.sequence < earliest - 1)) {
            return { ...current, reset: true, changes: [] };
        }
        const changes = db.prepare('SELECT id, kind, character_id AS characterId, chat_id AS chatId FROM state_changes WHERE id > ? AND (origin IS NULL OR origin != ?) ORDER BY id').all(previous.sequence, origin);
        return { ...current, reset: false, changes };
    }
    return { cursor, record, reset, since };
}
function registerChangeFeed(app, { feed, auth }) {
    let connections = 0;
    app.get('/api/changes', async (req, res) => {
        if (!await auth(req, res)) return;
        if (connections >= 20) return res.status(429).end();
        let previous;
        try { previous = JSON.parse(typeof req.query.cursor === 'string' ? req.query.cursor : 'null'); } catch {}
        if (previous && (typeof previous !== 'object' || typeof previous.epoch !== 'string')) previous = null;
        res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        connections++;
        const send = () => {
            const result = feed.since(previous, typeof req.headers['x-session-id'] === 'string' ? req.headers['x-session-id'] : '');
            previous = { epoch: result.epoch, sequence: result.sequence };
            if (!res.write('data: ' + JSON.stringify(result) + '\n\n')) res.end();
            res.flush?.();
        };
        send();
        const timer = setInterval(send, 2000);
        // Reauthenticate on reconnect rather than retaining an expired JWT.
        const lifetime = setTimeout(() => res.end(), 4 * 60_000);
        res.once('close', () => { clearInterval(timer); clearTimeout(lifetime); connections--; });
    });
}
module.exports = { createChangeFeed, registerChangeFeed };
