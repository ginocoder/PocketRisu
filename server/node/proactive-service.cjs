const { createProactivity, DEFAULT_POLICY, localTime, validateDecision } = require('./proactivity.cjs');
const { decisionPrompt } = require('./decision-prompt.cjs');
const { parseDecisionResponse } = require('./decision-response.cjs');
const { createHeadlessHttp } = require('./headless-http.cjs');
const { createHash, randomUUID } = require('node:crypto');
const { discoverOpportunity, opportunitySourceProblem } = require('./outreach-discovery.cjs');
const { evidence, occasion, contactHistory, generationContext } = require('./outreach-context.cjs');
const { olderExamples, repeatedContact } = require('./outreach-repetition.cjs');
const { directive } = require('./contact-timing.cjs');
const { repeatsQuestion, unansweredEvents, ensureCompanionPlan, interaction, sentMessageIds, topicRepeated } = require('./companion-plans.cjs');
const { createRoutineSuggestions } = require('./routine-suggestions.cjs');
const { validateAvailability } = require('./availability.cjs');
const { outreachClock } = require('./outreach-clock.cjs');

function registerProactivity(app, { db, auth, activeSession, headless, activity, env = process.env, now = Date.now }) {
    const enabled = env.POCKETRISU_PROACTIVE_ENABLED === 'true' && env.POCKETRISU_HEADLESS_ENABLED === 'true';
    db.exec('CREATE TABLE IF NOT EXISTS proactive_settings (character_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, policy TEXT NOT NULL)');
    const inspection = require('./proactive-inspection.cjs').registerPromptInspection(app,{db,auth,activeSession,now});
    const routines = createRoutineSuggestions(db);
    const engines = new Map();
    const hash = value => createHash('sha256').update(value).digest('hex');
    const parsePayload = event => { try { return JSON.parse(event.payload || '{}'); } catch { return {}; } };
    function buildEngine(characterId, policy) {
        return createProactivity({ db, policy, characterId, now, tracksRequestBoundary:true,
            loadContext: async (event, day) => {
                let snapshot;
                try { snapshot = await headless.store.prepare(event); }
                catch (error) {
                    if (error?.message === 'CHAT_BUSY') return { revision: 'busy', active: true, lastActivityAt: now() };
                    if (error?.message?.includes('CHAT_MISSING')) return { revision: null, cancellationReason: 'missing-chat' };
                    throw error;
                }
                const character = snapshot.database.characters.find(character => character.chaId === event.character_id);
                const chat = character?.chats.find(chat => chat.id === event.chat_id);
                const payload = parsePayload(event);
                const sentIds = sentMessageIds(db, characterId, event.chat_id);
                const problem = opportunitySourceProblem(chat, payload, sentIds);
                if (problem) return { revision: null, cancellationReason: problem };
                const user = chat.message.findLast(m=>m.role==='user');
                const lastUserAt = Number(user?.time) || 0;
                const cue = user && directive(user, policy.timezone);
                const sent = db.prepare("SELECT updated_at FROM proactive_events WHERE character_id = ? AND status = 'sent' ORDER BY updated_at DESC").all(characterId);
                const threshold = now() - 48 * 3600_000;
                const attempts = db.prepare('SELECT d.id, d.event_id, d.attempted_at FROM proactive_decisions d JOIN proactive_events e ON e.id = d.event_id WHERE e.character_id = ? AND d.attempted_at >= ? AND (d.provider_started IS NULL OR d.provider_started=1) ORDER BY d.id').all(characterId, threshold);
                const legacy = db.prepare('SELECT id, decision_at FROM proactive_events e WHERE character_id = ? AND decision_at >= ? AND NOT EXISTS (SELECT 1 FROM proactive_decisions d WHERE d.event_id = e.id)').all(characterId, threshold);
                let decisionCallsToday = attempts.filter(attempt => localTime(attempt.attempted_at, policy.timezone).day === day).length + legacy.filter(attempt => localTime(attempt.decision_at, policy.timezone).day === day).length;
                const state = db.prepare('SELECT status FROM proactive_events WHERE id = ?').get(event.id)?.status;
                const currentAttempt = attempts.filter(attempt => attempt.event_id === event.id).at(-1);
                if (['deciding','generating','prepared'].includes(state) && currentAttempt && localTime(currentAttempt.attempted_at, policy.timezone).day === day) decisionCallsToday--;
                if (['deciding','generating','prepared'].includes(state) && !currentAttempt && legacy.some(attempt => attempt.id === event.id && localTime(attempt.decision_at, policy.timezone).day === day)) decisionCallsToday--;
                const completed = payload.companion ? interaction(chat, sentIds) : null;
                const daily = sent.filter(event => localTime(event.updated_at, policy.timezone).day === day).length;
                return { revision: snapshot.revision, active: activity.isActive(characterId), lastActivityAt: completed ? Math.max(lastUserAt, completed.tail.time, payload.requestedAt ? 0 : payload.completedObservedAt || 0) : lastUserAt,
                    lastProactiveAt: sent[0]?.updated_at || 0, sentToday: daily, decisionCallsToday,
                    unanswered: unansweredEvents(db,characterId,chat).length,
                    paused: cue?.kind==='pause', holdUntil: cue?.kind==='temporary-hold' ? cue.at : undefined,
                    snapshot, chat, character, sentIds, recentOutreach: db.prepare("SELECT decision, updated_at FROM proactive_events WHERE character_id = ? AND chat_id = ? AND status = 'sent' AND updated_at >= ? ORDER BY updated_at DESC LIMIT 6").all(characterId, event.chat_id, now() - 86400000).flatMap(row => { try { const d = JSON.parse(row.decision); return [{ topic: d.intent?.topic || d.reason, category: d.intent?.category || 'follow-up', sentAt: row.updated_at }]; } catch { return []; } }),
                };
            },
            decide: async ({ event, context, now, timezone, markRequestStarted }) => {
                if (!enabled) throw Error('PROACTIVITY_DISABLED');
                await headless.validate({ job: event, snapshot: context.snapshot, initiation: { timezone } });
                const { resolveHeadlessModel } = require('./headless-generated/character-runtime.cjs');
                const { loadDeepSeekTokenizer } = require('./headless-tokenizer.cjs');
                const model = resolveHeadlessModel(context.snapshot.database, event.character_id, event.chat_id);
                if (!model?.url || model.tokenizer !== 13) throw Error('HEADLESS_UNSUPPORTED:decision-model');
                const tokenizer = await loadDeepSeekTokenizer();
                const payload = parsePayload(event);
                context.history = contactHistory(context.chat,context.sentIds,now,timezone);
                const {recent,contacts,linked,older,comparison} = context.history;
                // Avoid feeding sent DMs back into decision memory ranking.
                const query = payload.automatic ? recent.filter(m=>!m.proactive && !context.sentIds.has(m.chatId)).slice(-4).map(m=>m.data).join(' ').slice(-512) : payload.description || '';
                const words = [...new Set(query.toLowerCase().split(/\W+/).filter(word=>word.length>3))].slice(-24);
                const summaries = context.chat.hypaV3Data?.summaries || [];
                const opportunity = occasion(payload,now,timezone);
                const sentMemos = new Set([...linked].map(m=>m.chatId).filter(Boolean));
                const ranked = summaries.map((summary, index) => {
                    const text = summary.text.toLowerCase();
                    return { summary, index, score: words.filter(word => text.includes(word)).length };
                })
                    .sort((a, b) => b.score - a.score || b.index - a.index).slice(0, 32).map(({summary}) => {
                        // Some summaries still describe the character as wanting
                        // to ask a question that the source DM already asked.
                        const covered = Array.isArray(summary.chatMemos) && summary.chatMemos.some(id=>sentMemos.has(id));
                        return covered ? '[Historical summary including completed outreach] ' + summary.text : summary.text;
                    });
                const input = { currentTime: outreachClock(now, timezone), scheduledTime: outreachClock(event.due_at, timezone), relevantMemories: ranked, truncated: false,
                    character: { examples: payload.companion ? String(context.character.exampleMessage || '').slice(0,4000) : undefined, name: context.character.name, description: context.character.desc, personality: context.character.personality, scenario: context.character.scenario || undefined },
                    recentMessages: recent.filter(m=>!linked.has(m)).map(message => ({ id: policy.routineSuggestions ? message.chatId : undefined, text: message.data, ...evidence(message, now, timezone) })),
                    unanswered:context.unanswered, completedContacts:contacts.length ? contacts : undefined,
                    priorOutreachToAvoid: opportunity.priority ? undefined : olderExamples(older, [query,...ranked.slice(0,4)].join(' ')),
                    opportunity,
                };
                while (tokenizer.encode(JSON.stringify(input)).length > Math.min(12_000, (context.snapshot.database.maxContext || 16000) - 512)) {
                    input.truncated = true;
                    // Keep the highest-ranked summaries and the repeat evidence
                    // ahead of low-ranked history when the context is full.
                    if (input.relevantMemories.length>4) input.relevantMemories.pop();
                    else if (input.priorOutreachToAvoid?.length) input.priorOutreachToAvoid.pop();
                    else if (input.relevantMemories.length) input.relevantMemories.pop();
                    else if (input.recentMessages.length > 2) input.recentMessages.shift();
                    else throw Error('DECISION_CONTEXT_TOO_LARGE');
                }
                let lastFailure;
                context.capture = inspection.begin(event);
                const transport=createHeadlessHttp({onPrompt:context.capture?.('decision'),allowTestLoopback:env.NODE_ENV==='test' && env.POCKETRISU_TEST_ALLOW_LOOPBACK_INFERENCE==='true',onFailure:code=>{lastFailure=code},onRequestStart:markRequestStarted});
                let response;
                try { response = await transport.globalFetch(model.url, { headers: { authorization: 'Bearer ' + (model.key || '') }, body: {
                    model: model.internalId, temperature: 0, max_tokens: payload.companion ? (policy.routineSuggestions ? 768 : 512) : 256,
                    messages: [
                        { role: 'system', content: decisionPrompt({companion:payload.companion===true,routines:policy.routineSuggestions,previous:comparison.length>0 || context.unanswered>0}) },
                        { role: 'user', content: JSON.stringify(input) },
                    ],
                } });
                } catch (error) { if (lastFailure) throw Error(lastFailure); throw error; }
                if (!response.ok) throw Error('PROVIDER_HTTP_' + response.status);
                if (lastFailure) throw Error(lastFailure);
                const decision = parseDecisionResponse(response.data,{requireIntent:payload.companion===true});
                if (payload.companion && (decision?.action === 'send' || decision?.send === true) && !input.opportunity.priority &&
                    (topicRepeated(decision.intent, context.recentOutreach) || repeatsQuestion(decision, contacts) || repeatedContact(decision.intent?.topic, comparison))) {
                    return { action:'defer', nextCheckAt: now + 15 * 60000, reason:'Choose a different topic after a short pause.', reasonCode:'repetition', priority:'normal' };
                }
                if (payload.companion && policy.routineSuggestions && db.prepare('SELECT status FROM proactive_events WHERE id=?').get(event.id)?.status === 'deciding') {
                    validateDecision(decision);
                    const fresh = await headless.store.prepare(event);
                    if (fresh.revision === context.snapshot.revision && db.prepare('SELECT status FROM proactive_events WHERE id=?').get(event.id)?.status === 'deciding' && JSON.parse(settings(characterId)?.policy || '{}').routineSuggestions) routines.capture(characterId, context.chat, decision?.routineCandidates, now, timezone);
                }
                return decision;
            },
            pipeline: {
                kind: 'shared-character-pipeline',
                generate: ({ event, context, decision, now, timezone, markRequestStarted }) => headless.generate({
                    job: event, snapshot: context.snapshot, onPrompt:context.capture?.('generation'), onRequestStart:markRequestStarted,
                    initiation: generationContext(context.chat,decision,parsePayload(event),now,timezone,context.unanswered,context.history),
                }),
                repeated: ({event, context, result, now, timezone}) => {
                    const payload=parsePayload(event);
                    if (!payload.automatic || occasion(payload,now,timezone).priority) return false;
                    // Rebuild on recovery. Only the original snapshot is eligible
                    // for comparison, never the generated chat awaiting commit.
                    const {comparison}=context.history || contactHistory(context.chat,context.sentIds,now,timezone);
                    const parts=(result.messages || []).filter(m=>m.role==='char').map(m=>m.data);
                    return parts.some(text=>repeatedContact(text,comparison)) ||
                        (parts.length>1 && repeatedContact(parts.join(' '),comparison));
                },
            },
            commitAtomically: ({ event, result, expectedRevision, operationId, validateCommit, markSent }) => headless.store.commit({
                job: { ...event, revision: expectedRevision }, result, operationId,
                validateState: validateCommit, markCommitted: markSent, proactive: true,
            }),
        });
    }
    function engine(characterId, policy) {
        const fingerprint = JSON.stringify(policy);
        if (engines.get(characterId)?.fingerprint !== fingerprint) engines.set(characterId, { fingerprint, service: buildEngine(characterId, policy) });
        return engines.get(characterId).service;
    }
    const safePolicy = input => {
        const policy = { ...DEFAULT_POLICY };
        for (const key of Object.keys(policy)) if (input?.[key] !== undefined) policy[key] = input[key];
        if (typeof policy.timezone !== 'string' || policy.timezone.length > 100) throw Error('INVALID_POLICY');
        localTime(now(), policy.timezone);
        for (const key of ['quietStart', 'quietEnd']) if (!Number.isInteger(policy[key]) || policy[key] < 0 || policy[key] > 23) throw Error('INVALID_POLICY');
        if (!Number.isInteger(policy.dailyLimit) || policy.dailyLimit < 0 || policy.dailyLimit > 10 ||
            !Number.isInteger(policy.unansweredLimit) || policy.unansweredLimit < 0 || policy.unansweredLimit > 3 || !Number.isInteger(policy.decisionLimit) || policy.decisionLimit < 0 || policy.decisionLimit > 48) throw Error('INVALID_POLICY');
        for (const key of ['cooldownMs', 'inactivityMs']) if (!Number.isFinite(policy[key]) || policy[key] < 60_000 || policy[key] > 30 * 86400_000) throw Error('INVALID_POLICY');
        if (typeof policy.automaticDiscovery !== 'boolean' || !Number.isInteger(policy.discoveryIntervalMs) || policy.discoveryIntervalMs < 1800000 || policy.discoveryIntervalMs > 86400000) throw Error('INVALID_POLICY');
        if (!['follow-up','companion'].includes(policy.outreachProfile) || !Number.isInteger(policy.recontactMinMs) || !Number.isInteger(policy.recontactMaxMs) || policy.recontactMinMs < 60000 || policy.recontactMaxMs < policy.recontactMinMs || policy.recontactMaxMs > 86400000 || !Number.isInteger(policy.maxDeferrals) || policy.maxDeferrals < 0 || policy.maxDeferrals > 6) throw Error('INVALID_POLICY');
        if (typeof policy.routineSuggestions !== 'boolean') throw Error('INVALID_POLICY');
        policy.availability = validateAvailability(policy.availability);
        return policy;
    };
    const settings = id => db.prepare('SELECT * FROM proactive_settings WHERE character_id = ?').get(id);
    // Initialize additive event tables even while disabled, without inference.
    createProactivity({ db, now, loadContext: async () => null, pipeline: null, decide: async () => null, commit: () => {} });
    app.get('/api/proactivity', async (req, res) => {
        if (!await auth(req, res)) return;
        res.json({ enabled, defaults: DEFAULT_POLICY, characters: db.prepare('SELECT * FROM proactive_settings').all().map(row => ({ characterId: row.character_id, enabled: !!row.enabled, policy: JSON.parse(row.policy) })) });
    });
    app.put('/api/proactivity/:characterId', async (req, res) => {
        if (!await auth(req, res)) return;
        if (!activeSession(req, res, { changesData: false })) return;
        if (!enabled) return res.status(503).json({ code: 'PROACTIVITY_DISABLED' });
        try {
            if (req.params.characterId.length > 256) throw Error('INVALID_CHARACTER');
            const policy = safePolicy(req.body?.policy);
            const previousRules = JSON.parse(settings(req.params.characterId)?.policy || '{}').availability || [];
            const newLearned = policy.availability.filter(rule=>rule.id.startsWith('routine-') && !previousRules.some(old=>old.id===rule.id));
            if (newLearned.length) {
                const target=await headless.store.discoveryTarget(req.params.characterId);
                const snapshot=await headless.store.prepare({character_id:req.params.characterId,chat_id:target});
                const chat=snapshot.database.characters.find(c=>c.chaId===req.params.characterId)?.chats.find(c=>c.id===target);
                const valid=chat ? routines.list(req.params.characterId,chat,now(),policy.timezone) : [];
                if (newLearned.some(rule=>!valid.some(candidate=>JSON.stringify(validateAvailability([candidate.rule])[0])===JSON.stringify(rule)))) throw Error('STALE_ROUTINE');
            }
            db.transaction(() => {
            const previousSettings = settings(req.params.characterId);
            const previousPolicy = previousSettings ? { ...DEFAULT_POLICY, ...JSON.parse(previousSettings.policy) } : DEFAULT_POLICY;
            if (JSON.stringify(previousPolicy.availability) !== JSON.stringify(policy.availability)) db.prepare("UPDATE proactive_events SET due_at = MIN(due_at, ?), reason_code = 'availability-changed', updated_at = ? WHERE character_id = ? AND status = 'pending' AND reason_code = 'availability'").run(now(),now(),req.params.characterId);
            const resetAutomatic = !policy.automaticDiscovery || previousPolicy.outreachProfile !== policy.outreachProfile || previousPolicy.recontactMinMs !== policy.recontactMinMs || previousPolicy.recontactMaxMs !== policy.recontactMaxMs;
            policy.planRevision = (resetAutomatic || !!previousSettings?.enabled !== (req.body?.enabled === true)) ? randomUUID() : previousPolicy.planRevision || 'initial';
            if (resetAutomatic) {
                for (const event of db.prepare("SELECT id, payload FROM proactive_events WHERE character_id = ? AND status = 'pending'").all(req.params.characterId)) {
                    if (parsePayload(event).automatic) db.prepare("UPDATE proactive_events SET status = 'cancelled', reason_code = 'policy-changed', resolved_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), event.id);
                }
            }
            db.prepare("UPDATE proactive_events SET status = 'cancelled', checkpoint = NULL, reason_code = 'policy-changed', resolved_at = ? WHERE character_id = ? AND status IN ('deciding', 'generating', 'prepared')").run(now(), req.params.characterId);
            routines.syncConfirmed(req.params.characterId,policy.availability);
            db.prepare('INSERT OR REPLACE INTO proactive_settings VALUES (?, ?, ?)').run(req.params.characterId, req.body?.enabled === true ? 1 : 0, JSON.stringify(policy));
            })();
            res.json({ success: true });
        } catch { res.status(400).json({ code: 'INVALID_POLICY' }); }
    });
    app.get('/api/proactivity/:characterId/routines', async (req,res) => {
        if (!await auth(req,res)) return;
        const row=settings(req.params.characterId);
        if (!row || !JSON.parse(row.policy).routineSuggestions) return res.json([]);
        try {
            const target=await headless.store.discoveryTarget(row.character_id);
            if (!target) return res.json([]);
            const snapshot=await headless.store.prepare({character_id:row.character_id,chat_id:target});
            const chat=snapshot.database.characters.find(c=>c.chaId===row.character_id)?.chats.find(c=>c.id===target);
            res.json(chat ? routines.list(row.character_id,chat,now(),JSON.parse(row.policy).timezone) : []);
        } catch { res.status(409).json({code:'ROUTINE_CONTEXT_UNAVAILABLE'}); }
    });
    app.delete('/api/proactivity/:characterId/routines/:id', async(req,res)=>{
        if (!await auth(req,res)) return;
        if (!activeSession(req,res,{changesData:false})) return;
        routines.dismiss(req.params.characterId,req.params.id);res.json({success:true});
    });
    app.get('/api/proactivity/:characterId/events', async (req, res) => {
        if (!await auth(req, res)) return;
        res.json(db.prepare('SELECT id, chat_id AS chatId, created_at AS createdAt, scheduled_at AS scheduledAt, decision_at AS decisionStartedAt, decision_outcome_at AS decisionAt, resolved_at AS resolvedAt, pre_request_retries AS preRequestRetries, request_started AS requestStarted, deferrals, due_at AS dueAt, expires_at AS expiresAt, status, failure_code AS failureCode, reason_code AS reasonCode, payload, decision FROM proactive_events WHERE character_id = ? ORDER BY updated_at DESC LIMIT 100').all(req.params.characterId).map(event => ({ ...event, attempts: db.prepare('SELECT attempted_at AS startedAt, outcome_at AS outcomeAt, action, provider_started AS providerStarted, reason_code AS reasonCode FROM proactive_decisions WHERE event_id = ? ORDER BY id DESC LIMIT 10').all(event.id) })));
    });
    app.post('/api/proactivity/:characterId/events', async (req, res) => {
        if (!await auth(req, res)) return;
        if (!activeSession(req, res, { changesData: false })) return;
        if (!enabled) return res.status(503).json({ code: 'PROACTIVITY_DISABLED' });
        try {
            const row = settings(req.params.characterId);
            if (!row) throw Error('SET_POLICY_FIRST');
            const { id, chatId, dueAt, expiresAt, description, sourceMessageId } = req.body || {};
            if (typeof description !== 'string' || description.length > 500 || expiresAt > dueAt + 7 * 86400_000) throw Error('INVALID_EVENT');
            const snapshot = await headless.store.prepare({ character_id: req.params.characterId, chat_id: chatId });
            const chat = snapshot.database.characters.find(character => character.chaId === req.params.characterId)?.chats.find(chat => chat.id === chatId);
            const source = sourceMessageId ? chat?.message.find(message => message.chatId === sourceMessageId) : null;
            if (sourceMessageId && !source) throw Error('INVALID_SOURCE');
            engine(row.character_id, JSON.parse(row.policy)).schedule({ id, characterId: row.character_id, chatId, dueAt, expiresAt,
                payload: { description, ...(source ? { sourceMessageId, sourceHash: hash(source.data) } : {}) },
            });
            res.status(201).json({ success: true });
        } catch (error) {
            const code = ['SET_POLICY_FIRST', 'INVALID_EVENT', 'INVALID_SOURCE', 'EVENT_ID_CONFLICT', 'CHAT_BUSY', 'HEADLESS_CHAT_MISSING'].includes(error.message)
                ? error.message : error.message === 'HEADLESS_UNSUPPORTED:unhydrated-chat' ? 'CHAT_NOT_HYDRATED' : 'INVALID_EVENT';
            res.status(code === 'CHAT_BUSY' ? 409 : 400).json({ code });
        }
    });
    app.delete('/api/proactivity/:characterId/events/:id', async (req, res) => {
        if (!await auth(req, res)) return;
        if (!activeSession(req, res, { changesData: false })) return;
        const row = settings(req.params.characterId);
        if (row && db.prepare('SELECT 1 FROM proactive_events WHERE id = ? AND character_id = ?').get(req.params.id, row.character_id)) engine(row.character_id, JSON.parse(row.policy)).cancel(req.params.id);
        res.json({ success: true });
    });
    let running = false;
    async function tick() {
        if (!enabled || running) return;
        running = true;
        try {
            for (const row of db.prepare('SELECT * FROM proactive_settings WHERE enabled = 1').all()) {
                const policy = { ...DEFAULT_POLICY, ...JSON.parse(row.policy) };
                const service = engine(row.character_id, policy);
                if (policy.automaticDiscovery) {
                    try {
                        // Use the character's selected chat; never enumerate/copy
                        // unrelated histories into an inference request.
                        const target = await headless.store.discoveryTarget(row.character_id);
                        if (target) {
                            const snapshot = await headless.store.prepare({ character_id: row.character_id, chat_id: target });
                            const chat = snapshot.database.characters.find(character => character.chaId === row.character_id)?.chats.find(chat => chat.id === target);
                            if (chat && policy.outreachProfile === 'companion') {
                                ensureCompanionPlan({ db, service, characterId: row.character_id, chat, policy, now: now() });
                            } else {
                            const opportunity = chat && discoverOpportunity({ characterId: row.character_id, chat, now: now(), intervalMs: policy.discoveryIntervalMs });
                            if (opportunity) service.schedule(opportunity);
                            }
                        }
                    } catch { /* busy/missing chat: no inference, retry next tick */ }
                }
                await service.tick();
            }
        } finally { running = false; }
    }
    const interval = env.NODE_ENV === 'test' && env.POCKETRISU_TEST_SCHEDULER_MS ? Math.max(20, Number(env.POCKETRISU_TEST_SCHEDULER_MS) || 60_000) : 60_000;
    const timer = enabled ? setInterval(() => { tick().catch(() => {}); }, interval) : null;
    timer?.unref();
    return { tick, clearInspection:inspection.clear, stop: () => timer && clearInterval(timer) };
}
module.exports = { registerProactivity };
