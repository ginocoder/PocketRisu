const { createHash } = require('node:crypto');
const { validateAvailability } = require('./availability.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const lifetime = 30 * 86400000;
function createRoutineSuggestions(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS routine_suggestions (
        id TEXT PRIMARY KEY, character_id TEXT NOT NULL, chat_id TEXT NOT NULL,
        source_id TEXT NOT NULL, source_hash TEXT NOT NULL, quote TEXT NOT NULL,
        rule TEXT NOT NULL, timezone TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
    )`);
    function capture(characterId, chat, values, now, timezone) {
        if (!Array.isArray(values)) return;
        for (const value of values.slice(0,3)) {
            try {
                const source = chat.message.slice(-32).find(message => message.role === 'user' && message.chatId === value.sourceMessageId);
                if (!source || !Number.isFinite(source.time) || source.time > now || source.time + lifetime <= now || typeof value.quote !== 'string' || value.quote.length < 12 || value.quote.length > 300 || !source.data.includes(value.quote)) continue;
                const sourceHash = hash(source.data);
                const rule = validateAvailability([{id:'candidate',label:value.label,kind:'weekly',days:value.days,start:value.start,end:value.end}])[0];
                const id = hash(JSON.stringify([characterId,chat.id,source.chatId,sourceHash,rule.days.sort(),rule.start,rule.end,timezone]));
                rule.id = 'routine-' + id;
                rule.expiresAt = source.time + lifetime;
                if (db.prepare("SELECT count(*) AS n FROM routine_suggestions WHERE character_id=? AND status='pending' AND expires_at>?").get(characterId,now).n >= 32) continue;
                db.prepare('INSERT OR IGNORE INTO routine_suggestions(id,character_id,chat_id,source_id,source_hash,quote,rule,timezone,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,characterId,chat.id,source.chatId,sourceHash,value.quote,JSON.stringify(rule),timezone,now,rule.expiresAt);
            } catch { /* Invalid model candidates never change availability or fail a turn. */ }
        }
    }
    function list(characterId, chat, now, timezone) {
        return db.prepare("SELECT * FROM routine_suggestions WHERE character_id=? AND chat_id=? AND status='pending' AND expires_at>? AND timezone=? ORDER BY created_at DESC LIMIT 32").all(characterId,chat.id,now,timezone).filter(row=>chat.message.some(message=>message.role==='user' && message.chatId===row.source_id && hash(message.data)===row.source_hash)).map(row=>({id:row.id,sourceMessageId:row.source_id,quote:row.quote,createdAt:row.created_at,expiresAt:row.expires_at,rule:JSON.parse(row.rule)}));
    }
    function syncConfirmed(characterId, rules) {
        for (const row of db.prepare("SELECT id,status FROM routine_suggestions WHERE character_id=? AND status IN ('pending','confirmed')").all(characterId)) {
            const confirmed=rules.some(rule=>rule.id==='routine-'+row.id);
            if (confirmed || row.status==='confirmed') db.prepare('UPDATE routine_suggestions SET status=? WHERE id=?').run(confirmed?'confirmed':'dismissed',row.id);
        }
    }
    function dismiss(characterId,id) { db.prepare("UPDATE routine_suggestions SET status='dismissed' WHERE id=? AND character_id=? AND status='pending'").run(id,characterId); }
    return {capture,list,syncConfirmed,dismiss};
}
module.exports = {createRoutineSuggestions};
