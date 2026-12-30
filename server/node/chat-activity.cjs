function createChatActivity(db, enabled) {
    if (enabled) db.exec(`CREATE TABLE IF NOT EXISTS chat_activity (
        character_id TEXT NOT NULL, chat_id TEXT NOT NULL, generation_id TEXT,
        until_at INTEGER NOT NULL, last_user_at INTEGER NOT NULL, PRIMARY KEY(character_id, chat_id)
    )`);
    function isActive(characterId, chatId, generationOnly = false) {
        if (!enabled) return false;
        return !!db.prepare(`SELECT 1 FROM chat_activity WHERE character_id = ? AND (? IS NULL OR chat_id = ?) AND until_at > ? ${generationOnly ? 'AND generation_id IS NOT NULL' : ''} LIMIT 1`).get(characterId, chatId ?? null, chatId ?? null, Date.now());
    }
    function register(app, auth) {
        app.post('/api/chat-activity', async (req, res) => {
            if (!await auth(req, res)) return;
            if (!enabled) return res.json({ enabled: false });
            const { characterId, chatId, generationId, action } = req.body || {};
            if (![characterId, chatId].every(value => typeof value === 'string' && value.length > 0 && value.length < 256) ||
                !['touch', 'begin', 'end'].includes(action) || (action !== 'touch' && (typeof generationId !== 'string' || generationId.length > 256))) return res.status(400).end();
            db.transaction(() => {
                const previous = db.prepare('SELECT * FROM chat_activity WHERE character_id = ? AND chat_id = ?').get(characterId, chatId);
                if (action === 'end' && previous?.generation_id !== generationId) return;
                const currentGeneration = action === 'begin' ? generationId : action === 'end' ? null : previous?.generation_id || null;
                db.prepare('INSERT OR REPLACE INTO chat_activity VALUES (?, ?, ?, ?, ?)').run(characterId, chatId, currentGeneration, Date.now() + (currentGeneration ? 90_000 : 30_000), Date.now());
                if (action !== 'end') {
                    for (const [table, stateField, states] of [['character_jobs', 'state', "'generating','prepared'"], ['proactive_events', 'status', "'deciding','generating','prepared'"]]) {
                        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue;
                        db.prepare(`UPDATE ${table} SET ${stateField} = 'cancelled', checkpoint = NULL WHERE character_id = ? AND chat_id = ? AND ${stateField} IN (${states})`).run(characterId, chatId);
                    }
                }
                db.prepare('DELETE FROM chat_activity WHERE last_user_at < ?').run(Date.now() - 7 * 86400_000);
            })();
            res.json({ enabled: true });
        });
    }
    return { isActive, register };
}
module.exports = { createChatActivity };
