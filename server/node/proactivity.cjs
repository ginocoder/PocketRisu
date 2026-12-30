const { failureCode } = require('./failure-code.cjs');
const { randomUUID } = require('node:crypto');
const { validateAvailability, busyRules, availabilityRetryAt } = require('./availability.cjs');

const DEFAULT_POLICY = Object.freeze({ timezone: 'UTC', quietStart: 22, quietEnd: 8, cooldownMs: 6 * 3600_000, inactivityMs: 30 * 60_000, dailyLimit: 2, unansweredLimit: 1, decisionLimit: 12, automaticDiscovery: false, discoveryIntervalMs: 7200000, outreachProfile: 'follow-up', recontactMinMs: 1800000, recontactMaxMs: 7200000, maxDeferrals: 3, routineSuggestions: false, availability: Object.freeze([]) });
function localTime(now, timezone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(now)).map(p => [p.type, p.value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
function policyGate(context, policy, now) {
    if (!context || typeof context.active !== 'boolean' || !Number.isFinite(context.lastActivityAt) || context.lastActivityAt < 0) return 'invalid-context';
    if (context.paused) return 'explicit-no-contact';
    if (context.holdUntil > now) return 'temporary-hold';
    const local = localTime(now, policy.timezone);
    const quiet = policy.quietStart !== policy.quietEnd && (policy.quietStart < policy.quietEnd
        ? local.hour >= policy.quietStart && local.hour < policy.quietEnd
        : local.hour >= policy.quietStart || local.hour < policy.quietEnd);
    if (quiet) return 'quiet-hours';
    if (busyRules(policy.availability, policy.timezone, now).length) return 'availability';
    if (context.active || now - context.lastActivityAt < policy.inactivityMs) return 'user-active';
    if (context.lastProactiveAt && now - context.lastProactiveAt < policy.cooldownMs) return 'cooldown';
    if ((context.sentToday || 0) >= policy.dailyLimit) return 'daily-limit';
    if ((context.decisionCallsToday || 0) >= policy.decisionLimit) return 'decision-budget';
    if ((context.unanswered || 0) >= policy.unansweredLimit) return 'unanswered';
    return null;
}
function validateDecision(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('DECISION_SHAPE_INVALID');
    const knownWarnings=['action-normalized','send-flag-normalized','priority-defaulted','priority-normalized','reason-missing','reason-shortened','reason-code-normalized','reason-code-unrecognized'];
    const warnings=new Set(Array.isArray(value.normalizations) ? value.normalizations.filter(code=>knownWarnings.includes(code)) : []);
    const slug=text=>typeof text==='string' ? text.trim().toLowerCase().replace(/[\s_]+/g,'-') : '';
    let sendFlag=null;
    if (typeof value.send==='boolean') sendFlag=value.send;
    else if (typeof value.send==='string' && ['true','false'].includes(value.send.trim().toLowerCase())) {sendFlag=value.send.trim().toLowerCase()==='true';warnings.add('send-flag-normalized');}
    else if (value.send!=null) throw Error('DECISION_SEND_FLAG_INVALID');
    let action=slug(value.action);
    action=({'no-send':'skip',decline:'skip',declined:'skip',postpone:'defer'})[action] || action;
    if (!action && (value.action==null || value.action==='') && sendFlag!==null) action=sendFlag?'send':'skip';
    if (!['send','defer','skip'].includes(action)) throw Error('DECISION_ACTION_INVALID');
    if (sendFlag!==null && sendFlag!==(action==='send')) throw Error('DECISION_ACTION_CONFLICT');
    const decision={send:action==='send'};
    if (value.action!==undefined && value.action!==null) {decision.action=action;if(value.action!==action)warnings.add('action-normalized');}
    const reason=typeof value.reason==='string' ? value.reason.trim() : '';
    if (!reason) {decision.reason='Reason omitted by model.';warnings.add('reason-missing');}
    else {decision.reason=reason.slice(0,500).replace(/[\uD800-\uDBFF]$/,'');if(reason.length>500)warnings.add('reason-shortened');}
    const priority=slug(value.priority);
    decision.priority=['normal','high'].includes(priority)?priority:'normal';
    if (decision.priority!==priority) warnings.add('priority-defaulted');
    else if (value.priority!==priority) warnings.add('priority-normalized');
    if (value.reasonCode!=null) {
        let code=slug(value.reasonCode);
        code=({'no-contact':'explicit-no-contact','do-not-contact':'explicit-no-contact'})[code] || code;
        if (['initiative','timing','busy','explicit-no-contact','repetition','no-suitable-topic','unclassified-skip'].includes(code)) {
            decision.reasonCode=code;if(code!==value.reasonCode)warnings.add('reason-code-normalized');
        } else {
            warnings.add('reason-code-unrecognized');
            // Preserve an explicit skip conservatively rather than guessing its
            // meaning and scheduling more paid checks for an unknown refusal.
            if (action==='skip') decision.reasonCode='unclassified-skip';
        }
    }
    if (action === 'defer') {
        const next = typeof value.nextCheckAt === 'number' ? value.nextCheckAt : typeof value.nextCheckAt === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value.nextCheckAt) ? Date.parse(value.nextCheckAt) : NaN;
        if (!Number.isFinite(next)) throw Error('INVALID_DEFERRAL');
        decision.nextCheckAt = next;
    }
    // A refusal/deferral cannot initiate dialogue; irrelevant placeholder intent
    // fields must not invalidate an otherwise valid no-send outcome.
    if (action === 'send' && value.intent !== undefined) {
        if (!value.intent || typeof value.intent !== 'object' || Array.isArray(value.intent)) throw Error('INVALID_INTENT_SHAPE');
        let category = typeof value.intent.category === 'string' ? value.intent.category.trim().toLowerCase().replace(/[\s_]+/g,'-') : '';
        category = ({followup:'follow-up',checkin:'check-in',reconnect:'casual-reconnection',reconnection:'casual-reconnection','casual-chat':'casual-reconnection'})[category] || category;
        if (!['casual-reconnection','question','opinion','interest','follow-up','check-in','reminder'].includes(category)) throw Error('INVALID_INTENT_CATEGORY');
        if (typeof value.intent.topic !== 'string' || !value.intent.topic.trim()) throw Error('INVALID_INTENT_TOPIC');
        const topic=value.intent.topic.trim();
        if (topic.length > 300) throw Error('INVALID_INTENT_TOPIC_TOO_LONG');
        decision.intent = { category, topic };
    }
    if (warnings.size) decision.normalizations=[...warnings];
    return decision;
}
function policyRetryAt(context, policy, now, gate) {
    if (gate === 'availability') return availabilityRetryAt(policy.availability, policy.timezone, now);
    if (gate === 'cooldown') return Math.max(now + 60000, context.lastProactiveAt + policy.cooldownMs);
    if (gate === 'user-active') return Math.max(now + 60000, context.lastActivityAt + policy.inactivityMs);
    if (gate === 'quiet-hours' || gate === 'daily-limit' || gate === 'decision-budget') {
        const day = localTime(now, policy.timezone).day;
        for (let time = Math.ceil((now + 1) / 60000) * 60000; time < now + 48 * 3600000; time += 60000) {
            const local = localTime(time, policy.timezone);
            if (gate === 'quiet-hours') {
                const quiet = policy.quietStart !== policy.quietEnd && (policy.quietStart < policy.quietEnd ? local.hour >= policy.quietStart && local.hour < policy.quietEnd : local.hour >= policy.quietStart || local.hour < policy.quietEnd);
                if (!quiet) return time;
            } else if (local.day !== day) return time;
        }
    }
    return now + 15 * 60000;
}

// Generation is injected from the shared normal character pipeline. This module
// never assembles a replacement character prompt and never creates a user turn.
// commit must be synchronous, revision-checked, and write to this SAME SQLite
// connection; its message + memory + outbox changes share the event transaction.
function createProactivity({ db, pipeline, decide, loadContext, commit, commitAtomically, now = Date.now, policy: configured = {}, characterId = null, leaseMs = 10 * 60_000, tracksRequestBoundary = false }) {
    const policy = { ...DEFAULT_POLICY, ...configured };
    policy.availability = validateAvailability(policy.availability);
    localTime(now(), policy.timezone); // Reject invalid IANA zones at configuration.
    for (const name of ['quietStart', 'quietEnd']) if (!Number.isInteger(policy[name]) || policy[name] < 0 || policy[name] > 23) throw Error('INVALID_POLICY');
    for (const name of ['cooldownMs', 'inactivityMs', 'dailyLimit', 'unansweredLimit', 'decisionLimit']) if (!Number.isFinite(policy[name]) || policy[name] < 0) throw Error('INVALID_POLICY');
    if (!['follow-up','companion'].includes(policy.outreachProfile) || !Number.isFinite(policy.recontactMinMs) || policy.recontactMinMs < 60000 || !Number.isFinite(policy.recontactMaxMs) || policy.recontactMaxMs < policy.recontactMinMs || policy.recontactMaxMs > 86400000 || !Number.isInteger(policy.maxDeferrals) || policy.maxDeferrals < 0 || policy.maxDeferrals > 6) throw Error('INVALID_POLICY');
    db.exec(`CREATE TABLE IF NOT EXISTS proactive_events (
        id TEXT PRIMARY KEY, character_id TEXT NOT NULL, chat_id TEXT NOT NULL,
        due_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL,
        reason_code TEXT, checkpoint TEXT, revision TEXT, updated_at INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS proactive_leases (
        chat_key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`);
    if (!db.prepare('PRAGMA table_info(proactive_events)').all().some(column => column.name === 'payload')) db.exec("ALTER TABLE proactive_events ADD COLUMN payload TEXT NOT NULL DEFAULT '{}'");
    if (!db.prepare('PRAGMA table_info(proactive_events)').all().some(column => column.name === 'decision')) db.exec('ALTER TABLE proactive_events ADD COLUMN decision TEXT');
    if (!db.prepare('PRAGMA table_info(proactive_events)').all().some(column => column.name === 'decision_at')) db.exec('ALTER TABLE proactive_events ADD COLUMN decision_at INTEGER');
    if (!db.prepare('PRAGMA table_info(proactive_events)').all().some(column => column.name === 'commit_attempts')) db.exec('ALTER TABLE proactive_events ADD COLUMN commit_attempts INTEGER NOT NULL DEFAULT 0');
    for (const [column, type] of [['pre_request_retrying','INTEGER NOT NULL DEFAULT 0'],['request_started','INTEGER'],['pre_request_retries','INTEGER NOT NULL DEFAULT 0'],['failure_code','TEXT'],['created_at','INTEGER'],['scheduled_at','INTEGER'],['decision_outcome_at','INTEGER'],['resolved_at','INTEGER'],['deferrals','INTEGER NOT NULL DEFAULT 0'],['sent_message_ids','TEXT']]) {
        if (!db.prepare('PRAGMA table_info(proactive_events)').all().some(item => item.name === column)) db.exec(`ALTER TABLE proactive_events ADD COLUMN ${column} ${type}`);
    }
    db.exec('CREATE TABLE IF NOT EXISTS proactive_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, attempted_at INTEGER NOT NULL, outcome_at INTEGER, action TEXT, reason_code TEXT)');
    if (!db.prepare('PRAGMA table_info(proactive_decisions)').all().some(column=>column.name==='provider_started')) db.exec('ALTER TABLE proactive_decisions ADD COLUMN provider_started INTEGER');
    db.exec('CREATE INDEX IF NOT EXISTS proactive_decisions_event ON proactive_decisions(event_id, id)');
    const owner = randomUUID();
    function schedule({ id, characterId, chatId, dueAt, expiresAt, payload = {} }) {
        if (![id, characterId, chatId].every(v => typeof v === 'string' && v.length > 0 && v.length <= 256) ||
            !Number.isFinite(dueAt) || !Number.isFinite(expiresAt) || expiresAt <= dueAt) throw Error('INVALID_EVENT');
        const encoded = JSON.stringify(payload);
        if (encoded.length > 4000) throw Error('INVALID_EVENT');
        const previous = db.prepare('SELECT character_id, chat_id, due_at, expires_at, payload FROM proactive_events WHERE id = ?').get(id);
        if (previous && (previous.character_id !== characterId || previous.chat_id !== chatId || previous.due_at !== dueAt || previous.expires_at !== expiresAt || previous.payload !== encoded)) throw Error('EVENT_ID_CONFLICT');
        db.prepare(`INSERT OR IGNORE INTO proactive_events(id, character_id, chat_id, due_at, expires_at, status, updated_at, payload, created_at, scheduled_at, request_started) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)` )
            .run(id, characterId, chatId, dueAt, expiresAt, now(), encoded, now(), dueAt, tracksRequestBoundary ? 0 : null);
    }
    function update(id, status, reason) {
        if (['sent','cancelled','declined','expired','blocked','uncertain','failed'].includes(status)) db.prepare('UPDATE proactive_events SET resolved_at = ? WHERE id = ?').run(now(), id);
        db.prepare("UPDATE proactive_events SET status = ?, reason_code = ?, checkpoint = CASE WHEN ? IN ('cancelled', 'declined', 'expired', 'blocked', 'uncertain', 'failed') THEN NULL ELSE checkpoint END, updated_at = ? WHERE id = ?").run(status, reason, status, now(), id);
    }
    function defer(event, retry, companion, reason) {
        if (event.deferrals >= policy.maxDeferrals) { update(event.id, 'blocked', 'deferral-limit'); return; }
        db.prepare(`UPDATE proactive_events SET status='pending', reason_code=?, due_at=?, expires_at=?,
            deferrals=deferrals+1, checkpoint=NULL, revision=NULL, commit_attempts=0, updated_at=? WHERE id=?`)
            .run(reason, retry, companion ? Math.max(event.expires_at, retry+86400000) : event.expires_at, now(), event.id);
    }
    function cancel(id) { db.prepare("UPDATE proactive_events SET status = 'cancelled', checkpoint = NULL, reason_code = 'cancelled', resolved_at = ?, updated_at = ? WHERE id = ? AND status NOT IN ('sent', 'declined', 'expired')").run(now(), now(), id); }
    const eventState = id => db.prepare('SELECT status FROM proactive_events WHERE id = ?').get(id)?.status;
    let running = false;
    async function tick() {
        if (running) return;
        running = true;
        try {
            const due = db.prepare("SELECT * FROM proactive_events WHERE status IN ('pending', 'prepared', 'deciding', 'generating') AND due_at <= ? AND (? IS NULL OR character_id = ?) ORDER BY due_at LIMIT 10").all(now(), characterId, characterId);
            for (const event of due) {
                const key = JSON.stringify([event.character_id, event.chat_id]);
                const claimed = db.transaction(() => {
                    const lease = db.prepare('SELECT * FROM proactive_leases WHERE chat_key = ?').get(key);
                    if (lease && lease.expires_at > now()) return false;
                    db.prepare('INSERT OR REPLACE INTO proactive_leases VALUES (?, ?, ?)').run(key, owner, now() + leaseMs);
                    return true;
                })();
                if (!claimed) continue;
                // Pending means no inference is in flight. A fresh evaluation
                // after a completed deferral gets its own dispatch boundary;
                // local retries retain their count through quiet-hour gates.
                if (tracksRequestBoundary && event.status === 'pending') {
                    db.prepare('UPDATE proactive_events SET request_started=0, pre_request_retries=CASE WHEN pre_request_retrying=0 THEN 0 ELSE pre_request_retries END WHERE id=?').run(event.id);
                }
                const heartbeat = setInterval(() => {
                    db.prepare('UPDATE proactive_leases SET expires_at = ? WHERE chat_key = ? AND owner = ?').run(now() + leaseMs, key, owner);
                }, Math.max(100, Math.floor(leaseMs / 3)));
                heartbeat.unref();
                try {
                    if (event.expires_at <= now()) {
                        const suppressed = ['availability', 'quiet-hours', 'user-active', 'cooldown', 'daily-limit', 'decision-budget', 'unanswered'].includes(event.reason_code);
                        const renewable = event.status==='pending' && JSON.parse(event.payload || '{}').companion && !event.pre_request_retrying;
                        update(event.id, 'expired', renewable && !suppressed ? 'expired-pending' : suppressed ? 'expired-after-' + event.reason_code : 'expired'); continue;
                    }
                    // A crashed generation has unknown provider completion/cost.
                    // Never automatically generate it again.
                    if (['deciding', 'generating'].includes(event.status) && tracksRequestBoundary && event.request_started === 0) throw Error('INTERRUPTED_BEFORE_REQUEST');
                    if (['deciding', 'generating'].includes(event.status)) { update(event.id, 'uncertain', 'interrupted-generation'); continue; }
                    if (!pipeline || pipeline.kind !== 'shared-character-pipeline') {
                        if (tracksRequestBoundary) throw Error('SHARED_PIPELINE_UNAVAILABLE');
                        update(event.id, 'blocked', 'shared-pipeline-unavailable'); continue;
                    }
                    const markRequestStarted = () => {
                        if (!['deciding','generating'].includes(eventState(event.id))) throw Error('EVENT_CANCELLED');
                        db.transaction(() => {
                            db.prepare('UPDATE proactive_events SET request_started=1 WHERE id=?').run(event.id);
                            db.prepare('UPDATE proactive_decisions SET provider_started=1 WHERE id=(SELECT MAX(id) FROM proactive_decisions WHERE event_id=?)').run(event.id);
                        })();
                    };
                    const context = await loadContext(event, localTime(now(), policy.timezone).day);
                    if (context?.revision == null) {
                        const reason = ['superseded-interaction', 'missing-chat', 'source-message-missing', 'source-message-edited', 'superseded-by-new-message'].includes(context?.cancellationReason) ? context.cancellationReason : 'missing-chat';
                        update(event.id, 'cancelled', reason); continue;
                    }
                    const companion = policy.outreachProfile === 'companion' && JSON.parse(event.payload || '{}').companion === true;
                    const gate = policyGate(context, policy, now());
                    if (eventState(event.id) !== event.status) continue;
                    if (gate === 'explicit-no-contact') { update(event.id,'declined',gate); continue; }
                    if (gate) {
                        // Deterministic suppression costs no inference. Re-evaluate
                        // later, within the original event's expiry window.
                        db.prepare("UPDATE proactive_events SET reason_code = ?, due_at = ?, updated_at = ? WHERE id = ?")
                            .run(gate, gate === 'temporary-hold' ? context.holdUntil : (companion || gate === 'availability') ? policyRetryAt(context, policy, now(), gate) : now() + 15 * 60_000, now(), event.id);
                        continue;
                    }
                    let result;
                    if (event.status === 'prepared') {
                        if (context.revision !== event.revision) { update(event.id, 'cancelled', 'stale-context'); continue; }
                        result = JSON.parse(event.checkpoint);
                    } else {
                        update(event.id, 'deciding', 'decision-started');
                        db.prepare('UPDATE proactive_events SET decision_at = ? WHERE id = ?').run(now(), event.id);
                        const attempt = db.prepare('INSERT INTO proactive_decisions(event_id, attempted_at, provider_started) VALUES (?, ?, ?)').run(event.id, now(), tracksRequestBoundary ? 0 : null).lastInsertRowid;
                        const decision = validateDecision(await decide({ event, context, now: now(), timezone: policy.timezone, markRequestStarted }));
                        db.prepare('UPDATE proactive_decisions SET outcome_at = ?, action = ?, reason_code = ? WHERE id = ?').run(now(), decision.action || (decision.send ? 'send' : 'skip'), decision.reasonCode || null, attempt);
                        db.prepare('UPDATE proactive_events SET decision = ?, failure_code=NULL, pre_request_retrying=0, decision_outcome_at = ? WHERE id = ?').run(JSON.stringify(decision), now(), event.id);
                        if (eventState(event.id) !== 'deciding') continue;
                        let retry = decision.action === 'defer' ? decision.nextCheckAt : null;
                        if (companion && !decision.send && !['explicit-no-contact','unclassified-skip'].includes(decision.reasonCode) && retry === null) retry = now() + Math.max(15 * 60000, policy.recontactMinMs / 2);
                        if (retry !== null) {
                            if (!Number.isSafeInteger(retry) || retry <= now() + 1000 || (companion ? retry > now() + 7 * 86400000 : retry >= event.expires_at)) { update(event.id, 'failed', 'invalid-deferral-time'); continue; }
                            defer(event,retry,companion,'model-deferred');
                            continue;
                        }
                        if (!decision.send) { update(event.id, 'declined', 'model-no-send'); continue; }
                        if (companion && !decision.intent) { update(event.id, 'failed', 'missing-character-intent'); continue; }
                        const beforeGeneration = await loadContext(event, localTime(now(), policy.timezone).day);
                        if (beforeGeneration.revision !== context.revision || policyGate(beforeGeneration, policy, now()) || event.expires_at <= now()) {
                            update(event.id, 'cancelled', 'stale-context'); continue;
                        }
                        update(event.id, 'generating', 'generation-started');
                        result = await pipeline.generate({ event, context, decision, now: now(), timezone: policy.timezone, markRequestStarted });
                        // Bound serialized checkpoints; this includes memory changes,
                        // not a second permanent conversation history.
                        const encoded = JSON.stringify(result);
                        if (typeof encoded !== 'string' || encoded.length > 16 * 1024 * 1024) throw Error('INVALID_GENERATION');
                        if (eventState(event.id) !== 'generating') continue;
                        db.prepare("UPDATE proactive_events SET status = 'prepared', checkpoint = ?, revision = ?, updated_at = ? WHERE id = ?")
                            .run(encoded, context.revision, now(), event.id);
                    }
                    const current = await loadContext(event, localTime(now(), policy.timezone).day);
                    if (current.revision !== context.revision || policyGate(current, policy, now()) || event.expires_at <= now()) {
                        update(event.id, 'cancelled', 'stale-context'); continue;
                    }
                    const validateCommit = () => {
                        if (!['prepared', 'generating'].includes(eventState(event.id))) throw Error('EVENT_CANCELLED');
                        const lease = db.prepare('SELECT owner, expires_at FROM proactive_leases WHERE chat_key = ?').get(key);
                        if (lease?.owner !== owner || lease.expires_at <= now()) throw Error('LEASE_LOST');
                    };
                    // Check processed dialogue, including restored checkpoints,
                    // before committing any chat, memory, receipt or push work.
                    if (pipeline.repeated?.({ event, context, result, now:now(), timezone:policy.timezone })) {
                        validateCommit();
                        if (companion) defer(event,now()+15*60000,true,'repeated-output');
                        else update(event.id,'declined','repeated-output');
                        continue;
                    }
                    const markSent = () => db.prepare("UPDATE proactive_events SET status = 'sent', reason_code = 'sent', checkpoint = NULL, updated_at = ?, resolved_at = ?, sent_message_ids = ? WHERE id = ?").run(now(), now(), JSON.stringify((result.messages || []).map(message => message.chatId).filter(Boolean)), event.id);
                    const mutation = { event, result, expectedRevision: context.revision, operationId: event.id, now: now(), validateCommit, markSent };
                    if (commitAtomically) await commitAtomically(mutation);
                    else db.transaction(() => { validateCommit(); commit(mutation); markSent(); })();
                } catch (error) {
                    // Do not log prompts, raw model decisions, provider errors or
                    // checkpoints. A prepared result can retry commit independently.
                    const state = eventState(event.id);
                    const receipt=db.prepare('SELECT request_started,pre_request_retries FROM proactive_events WHERE id=?').get(event.id);
                    if (tracksRequestBoundary && receipt?.request_started === 0 && ['pending','deciding','generating'].includes(state)) {
                        const diagnostic=failureCode(error);
                        const code=diagnostic==='GENERATION_ERROR_UNCLASSIFIED' ? 'PRE_REQUEST_ERROR_UNCLASSIFIED' : diagnostic;
                        db.transaction(()=>{
                            db.prepare('UPDATE proactive_events SET failure_code=? WHERE id=?').run(code,event.id);
                            db.prepare("UPDATE proactive_decisions SET outcome_at=?,action='error',reason_code=? WHERE id=(SELECT MAX(id) FROM proactive_decisions WHERE event_id=?) AND outcome_at IS NULL").run(now(),code,event.id);
                            const due=now()+(receipt.pre_request_retries === 0 ? 60000 : 300000);
                            if (receipt.pre_request_retries < 2 && due < event.expires_at) db.prepare("UPDATE proactive_events SET status='pending',reason_code='pre-request-retry',due_at=?,pre_request_retries=pre_request_retries+1,pre_request_retrying=1,resolved_at=NULL,updated_at=? WHERE id=?").run(due,now(),event.id);
                            else update(event.id,due>=event.expires_at?'expired':'failed',due>=event.expires_at?'expired-before-pre-request-retry':'pre-request-retries-exhausted');
                        })();
                        continue;
                    }
                    if (state === 'generating') {
                        db.prepare('UPDATE proactive_events SET failure_code = ? WHERE id = ?').run(failureCode(error?.upstreamFailureCode ? {code:error.upstreamFailureCode} : error),event.id);
                        update(event.id, 'uncertain', 'generation-failed');
                    }
                    else if (state === 'deciding') {
                        const diagnostic = failureCode(error);
                        const code = diagnostic === 'GENERATION_ERROR_UNCLASSIFIED' ? 'DECISION_ERROR_UNCLASSIFIED' : diagnostic;
                        db.transaction(() => {
                            db.prepare('UPDATE proactive_events SET failure_code = ? WHERE id = ?').run(code,event.id);
                            db.prepare("UPDATE proactive_decisions SET outcome_at = ?, action = 'error', reason_code = ? WHERE id = (SELECT MAX(id) FROM proactive_decisions WHERE event_id = ?) AND outcome_at IS NULL").run(now(),code,event.id);
                            update(event.id,'failed','decision-failed');
                        })();
                    }
                    else if (state === 'prepared') {
                        const attempts = db.prepare('SELECT commit_attempts FROM proactive_events WHERE id = ?').get(event.id).commit_attempts + 1;
                        // Retain the generated checkpoint for diagnosis/recovery;
                        // never repeat inference because persistence is failing.
                        db.prepare("UPDATE proactive_events SET status = ?, reason_code = 'commit-failed', commit_attempts = ?, due_at = ?, updated_at = ? WHERE id = ?")
                            .run(attempts >= 5 ? 'commit-failed' : 'prepared', attempts, now() + 1000 * 2 ** attempts, now(), event.id);
                    }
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
module.exports = { DEFAULT_POLICY, localTime, policyGate, validateDecision, createProactivity, policyRetryAt };
