const { createHash } = require('node:crypto');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function sentMessageIds(db, characterId, chatId) {
    const ids = new Set();
    for (const row of db.prepare("SELECT sent_message_ids FROM proactive_events WHERE character_id = ? AND chat_id = ? AND status = 'sent' AND sent_message_ids IS NOT NULL").all(characterId, chatId)) {
        try { for (const id of JSON.parse(row.sent_message_ids)) ids.add(id); } catch {}
    }
    return ids;
}
function interaction(chat, excluded = new Set()) {
    if (!chat || chat.isStreaming) return null;
    const messages = (chat.message || []).filter(message => !excluded.has(message.chatId));
    const tail = messages.at(-1);
    const user = [...messages].reverse().find(message => message.role === 'user');
    if (tail?.role !== 'char' || !tail.chatId || !user?.chatId || !tail.data || !Number.isFinite(tail.time) || !Number.isFinite(user.time)) return null;
    return { user, tail, hash: hash([user.chatId, user.data, user.time, tail.chatId, tail.data, tail.time]) };
}
function ensureCompanionPlan({ db, service, characterId, chat, policy, now = Date.now(), random = Math.random }) {
    const current = interaction(chat, sentMessageIds(db, characterId, chat.id));
    if (!current || current.tail.time > now) return null;
    const id = 'companion-' + hash([characterId, chat.id, current.hash, policy.planRevision || 'initial', policy.recontactMinMs, policy.recontactMaxMs]);
    // A persisted due/defer time is authoritative; never re-sample on a tick/restart.
    const existing = db.prepare('SELECT * FROM proactive_events WHERE id = ?').get(id);
    if (existing) return existing;
    const fuzzy = /(?:check|text|message|ping|talk|back)[\s\S]{0,50}\b(?:in a bit|in a little while|in a while|shortly)\b/i.test(current.user.data);
    const precise = /(?:check|text|message|ping|back)[\s\S]{0,50}\bin\s+(\d{1,3})\s*(minutes?|mins?|hours?|hrs?)\b/i.exec(current.user.data);
    let anchor = fuzzy || precise ? current.user.time : now;
    let low = policy.recontactMinMs, high = policy.recontactMaxMs;
    if (precise) { low = high = Math.min(86400000, Number(precise[1]) * (/^(hour|hr)/i.test(precise[2]) ? 3600000 : 60000)); }
    // A new Companion opt-in on old idle history schedules forward once, never
    // sends a backlog of missed contacts. Preserve the original anchor as evidence.
    const base = anchor + high < now ? now : anchor;
    const windowStart = Math.max(current.tail.time, base + low);
    const windowEnd = Math.max(windowStart, base + high);
    const dueAt = windowStart + Math.floor(Math.max(0, Math.min(0.999999999, random())) * (windowEnd - windowStart));
    db.transaction(() => {
    // Keep replacement provenance without copying conversation text into receipts.
    for (const old of db.prepare("SELECT id,payload FROM proactive_events WHERE character_id = ? AND chat_id = ? AND id LIKE 'companion-%' AND status IN ('pending','deciding','generating','prepared')").all(characterId,chat.id)) {
        let payload; try { payload=JSON.parse(old.payload); } catch { payload={}; }
        const change = payload.sourceMessageId !== current.user.chatId ? 'new-user-turn'
            : payload.sourceHash !== createHash('sha256').update(current.user.data).digest('hex') ? 'user-text-edited'
            : !payload.replyMessageId ? 'interaction-changed'
            : payload.replyMessageId !== current.tail.chatId ? 'new-character-reply'
            : payload.replyHash !== createHash('sha256').update(current.tail.data).digest('hex') ? 'character-text-edited'
            : payload.sourceMessageTime !== current.user.time || payload.messageTime !== current.tail.time ? 'timestamp-changed' : 'interaction-changed';
        payload.replacement={eventId:id,change,at:now};
        db.prepare("UPDATE proactive_events SET status='cancelled',checkpoint=NULL,reason_code='superseded-interaction',payload=?,resolved_at=?,updated_at=? WHERE id=?").run(JSON.stringify(payload),now,now,old.id);
    }
    service.schedule({ id, characterId, chatId: chat.id, dueAt, expiresAt: windowEnd + 86400000,
        payload: { automatic: true, companion: true, interactionHash: current.hash, sourceMessageId: current.user.chatId, sourceHash: createHash('sha256').update(current.user.data).digest('hex'),
            replyMessageId:current.tail.chatId, replyHash:createHash('sha256').update(current.tail.data).digest('hex'), sourceMessageTime:current.user.time,
            anchorAt: anchor, completedObservedAt: now, messageTime: current.tail.time, resumedAt: base !== anchor ? now : null, windowStart, windowEnd, anchorKind: precise ? 'relative-request' : fuzzy ? 'fuzzy-request' : 'conversation-end-observed',
            description: 'Companion contact is welcome. Choose a natural reconnection, question, opinion or interest-based topic in character. Urgency or a promised task is not required; respect actual reasons not to interrupt.' } });
    })();
    return db.prepare('SELECT * FROM proactive_events WHERE id = ?').get(id);
}
function topicRepeated(intent, history) {
    if (!intent?.topic) return false;
    const words = text => new Set(String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
    const a = words(intent.topic);
    return history.some(previous => {
        const b = words(previous.topic); const overlap = [...a].filter(word => b.has(word)).length;
        return a.size && b.size && overlap / new Set([...a, ...b]).size >= 0.75;
    });
}
module.exports = { ensureCompanionPlan, interaction, sentMessageIds, topicRepeated };
