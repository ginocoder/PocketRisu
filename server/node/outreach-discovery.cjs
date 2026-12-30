const { createHash } = require('node:crypto');
const hash = text => createHash('sha256').update(text).digest('hex');
// A bounded automatic opportunity, not permission to send. The existing
// context-aware decision model must independently find a reason or decline.
function discoverOpportunity({ characterId, chat, now, intervalMs }) {
    const user = [...(chat.message || [])].reverse().find(message => message.role === 'user' && message.chatId);
    if (!user || !Number.isFinite(user.time) || user.time > now) return null;
    const window = Math.floor(now / intervalMs) * intervalMs;
    return {
        id: 'auto-' + hash(JSON.stringify([characterId, chat.id, user.chatId, user.data, window])),
        characterId, chatId: chat.id, dueAt: window, expiresAt: window + intervalMs,
        payload: { automatic: true, sourceMessageId: user.chatId, sourceHash: hash(user.data),
            description: 'Independently identify whether recent conversation or relevant memories justify outreach now. Consider commitments, unfinished topics and character interests. No outreach is required; do not invent urgency or events.' },
    };
}
function opportunitySourceProblem(chat, payload, excluded = new Set()) {
    if (!chat) return 'missing-chat';
    if (payload.companion && require('./companion-plans.cjs').interaction(chat, excluded)?.hash !== payload.interactionHash) return 'superseded-interaction';
    if (payload.requestSource) {
        const origin = chat.message.find(m=>m.role==='user' && m.chatId===payload.requestSource);
        if (!origin) return 'source-message-missing';
        if (require('./companion-plans.cjs').hash([origin.data,origin.time])!==payload.requestDigest) return 'source-message-edited';
    }
    if (!payload.sourceMessageId) return null;
    const source = chat.message.find(message => message.chatId === payload.sourceMessageId);
    if (!source) return 'source-message-missing';
    if (hash(source.data) !== payload.sourceHash) return 'source-message-edited';
    if (payload.automatic && [...chat.message].reverse().find(message => message.role === 'user')?.chatId !== payload.sourceMessageId) return 'superseded-by-new-message';
    return null;
}
module.exports = { discoverOpportunity, opportunitySourceProblem };
