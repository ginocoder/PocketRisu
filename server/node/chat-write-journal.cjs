// A bounded write-ahead journal, not a second chat history. Entries disappear
// atomically when their chat is incorporated into the ordinary database blob.
function createChatWriteJournal(db, { retainUnlisted = () => new Set(), onAccept = () => {} } = {}) {
    db.exec(`CREATE TABLE IF NOT EXISTS chat_write_journal (
        character_id TEXT NOT NULL, chat_id TEXT NOT NULL, payload BLOB NOT NULL,
        accepted_at INTEGER NOT NULL, PRIMARY KEY(character_id, chat_id)
    )`);
    const put = db.prepare('INSERT OR REPLACE INTO chat_write_journal VALUES (?, ?, ?, ?)');
    const remove = db.prepare('DELETE FROM chat_write_journal WHERE character_id = ? AND chat_id = ?');
    return {
        accept(characterId, chatId, payload, now = Date.now(), origin = null) {
            db.transaction(() => {
                put.run(characterId, chatId, payload, now);
                onAccept({ characterId, chatId, origin });
            })();
        },
        entries() { return db.prepare('SELECT * FROM chat_write_journal').all(); },
        checkpoint(snapshot, persist) {
            db.transaction(() => {
                persist();
                const retained = new Set(retainUnlisted());
                for (const character of snapshot.characters || []) {
                    for (const chat of character.chats || []) {
                        if (Array.isArray(chat?.message)) retained.delete(`${character.chaId}\0${chat.id}`);
                    }
                }
                for (const entry of db.prepare('SELECT character_id, chat_id FROM chat_write_journal').all()) {
                    if (!retained.has(`${entry.character_id}\0${entry.chat_id}`)) {
                        remove.run(entry.character_id, entry.chat_id);
                    }
                }
            })();
        },
        remove(characterId, chatId) { remove.run(characterId, chatId); },
        clear() { db.prepare('DELETE FROM chat_write_journal').run(); },
    };
}
module.exports = { createChatWriteJournal };
