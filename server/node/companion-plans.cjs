const { createHash } = require('node:crypto');
const { directive } = require('./contact-timing.cjs');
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
// Prefer durable chat order even when clocks tie. Deleted messages still
// consume a send until a later user reply, using the receipt as fallback.
function unansweredEvents(db, characterId, chat) {
    const user = chat.message.findLastIndex(m=>m.role==='user');
    const after = new Set(chat.message.slice(user+1).map(m=>m.chatId));
    const ids = new Set(chat.message.map(m=>m.chatId));
    return db.prepare("SELECT id, updated_at, sent_message_ids FROM proactive_events WHERE character_id=? AND chat_id=? AND status='sent' ORDER BY updated_at DESC,rowid DESC").all(characterId,chat.id).filter(row=>{
        let sent;
        try { sent = JSON.parse(row.sent_message_ids); } catch {}
        if (Array.isArray(sent) && sent.some(id=>ids.has(id))) return sent.some(id=>after.has(id));
        return row.updated_at > (chat.message[user]?.time || 0);
    });
}

// Carry a pending time across unrelated conversation turns without reviving
// cancelled events, consumed requests, or an edited/deleted source.
function pendingCue(db, characterId, chat, current, timezone) {
    const direct = directive(current.user, timezone);
    if (direct) return { ...direct, source: current.user, zone: timezone };
    const prior = db.prepare(`SELECT payload FROM proactive_events
        WHERE character_id=? AND chat_id=? AND status='pending' AND id LIKE 'companion-%'
        ORDER BY rowid DESC LIMIT 1`).get(characterId, chat.id);
    if (!prior) return null;
    const p = JSON.parse(prior.payload);
    if (!p.requestedAt || p.requestedAt <= current.user.time || !p.requestSource) return null;
    const source = chat.message.find(m=>m.role==='user' && m.chatId===p.requestSource);
    if (!source || hash([source.data,source.time])!==p.requestDigest) return null;
    return { kind:p.anchorKind, at:p.requestedAt, source, zone:p.requestedZone };
}

function renewable(event) {
    if (event?.status==='blocked') return event.reason_code==='deferral-limit';
    if (event?.status!=='expired' || event.pre_request_retrying || event.commit_attempts) return false;
    return event.reason_code==='expired-pending' ||
        (event.request_started===0 && event.reason_code?.startsWith('expired-after-'));
}

function ensureCompanionPlan({ db, service, characterId, chat, policy, now = Date.now(), random = Math.random }) {
    const current = interaction(chat, sentMessageIds(db, characterId, chat.id));
    if (!current || current.tail.time > now) return null;
    const key = [characterId, chat.id, current.hash, policy.planRevision || 'initial', policy.recontactMinMs, policy.recontactMaxMs];
    const lookup = db.prepare('SELECT * FROM proactive_events WHERE id = ?');
    const unanswered = unansweredEvents(db, characterId, chat);
    let id = 'companion-' + hash(key);
    if (unanswered.length) {
        if (unanswered.length >= policy.unansweredLimit) return lookup.get(unanswered[0].id);
        id = 'companion-' + hash([...key, 'after', unanswered[0].id]);
    }
    // Reuse the sampled time and never restart a cancelled or uncertain job.
    // After exhausting short retries allow one fresh evaluation cycle per day.
    let existing = lookup.get(id);
    if (renewable(existing)) {
        const latest = db.prepare("SELECT * FROM proactive_events WHERE character_id=? AND chat_id=? AND json_valid(payload) AND json_extract(payload,'$.cycleRoot')=? ORDER BY rowid DESC LIMIT 1").get(characterId,chat.id,id) || existing;
        if (!renewable(latest) || (latest.status==='blocked' && now-latest.updated_at < 86400000)) return latest;
        existing = latest;
    } else if (existing) return existing;
    const cycleRoot = existing ? id : undefined;
    if (existing) id = 'companion-' + hash([id,existing.id]);
    const cue = unanswered.length || existing ? null : pendingCue(db, characterId, chat, current, policy.timezone);
    const terminal = cue?.kind === 'pause' || cue?.kind === 'cancel';
    const anchor = cue ? cue.source.time : now;
    const missed = cue?.at && now-cue.at > 3600000;
    const exact = cue?.at && !missed;
    const base = !exact && (missed || anchor + policy.recontactMaxMs < now) ? now : anchor;
    const windowStart = exact ? cue.at : Math.max(current.tail.time, base + policy.recontactMinMs);
    const windowEnd = exact ? windowStart : Math.max(windowStart, base + policy.recontactMaxMs);
    const dueAt = exact ? windowStart : windowStart + Math.floor(Math.max(0, Math.min(0.999999999, random())) * (windowEnd - windowStart));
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
        payload: { cycleRoot, automatic: true, companion: true, interactionHash: current.hash, sourceMessageId: current.user.chatId, sourceHash: createHash('sha256').update(current.user.data).digest('hex'),
            replyMessageId:current.tail.chatId, replyHash:createHash('sha256').update(current.tail.data).digest('hex'), sourceMessageTime:current.user.time,
            anchorAt: anchor, completedObservedAt: now, messageTime: current.tail.time, resumedAt: base !== anchor ? now : null, windowStart, windowEnd, anchorKind: missed ? 'missed-request' : cue?.kind || (unanswered.length ? 'unanswered-followup' : 'conversation-end-observed'),
            requestedAt:cue?.at, requestedZone:cue?.at ? cue.zone : undefined,
            requestSource:cue?.at ? cue.source.chatId : undefined, requestDigest:cue?.at ? hash([cue.source.data,cue.source.time]) : undefined,
            description: 'Companion check' } });
    if (terminal) db.prepare("UPDATE proactive_events SET status='declined',reason_code=?,resolved_at=? WHERE id=?").run(cue.kind==='pause'?'explicit-no-contact':'request-cancelled',now,id);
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
// A different topic label can still request the same answer. Require both
// evidence of a repeated ask and overlap with an actual unanswered question.
function repeatsQuestion(decision, contacts) {
    const {topic,category}=decision.intent || {};
    if (!topic || !['question','check-in','follow-up','casual-reconnection'].includes(category)) return false;
    const silence=/\b(unanswered|no (?:reply|response|answer)|hasn['’]t (?:answered|replied|responded)|still waiting for (?:a |an )?(?:reply|response|answer))\b/i.test(decision.reason);
    // A decision may mention an unanswered idea while proposing a different
    // mechanic or observation. Require evidence of polling for a reply.
    const pending=/\b(?:questions?|answers?|reply|response|responded|replied|answered|waiting)\b/i.test(decision.reason);
    if (!(silence && pending) && !/\b(?:ask again|check again|re-ask|repeat the question)\b/i.test(topic)) return false;
    const terms=text=>new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[])
        .filter(t=>!['you','your','that','the','any','ever','did','has','was','about','for','and','how','what','still','have','with','yet','again'].includes(t)));
    const proposed=terms(topic);
    return contacts.some(c=>c.unanswered && /[?？]/.test(c.text) &&
        [...terms(c.text)].filter(word=>proposed.has(word)).length>=2);
}
module.exports = { repeatsQuestion, hash, unansweredEvents, ensureCompanionPlan, interaction, sentMessageIds, topicRepeated };
