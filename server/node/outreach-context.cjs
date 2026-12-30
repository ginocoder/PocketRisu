const { olderExamples } = require('./outreach-repetition.cjs');
const { outreachClock } = require('./outreach-clock.cjs');
const { wallTime, cueText } = require('./contact-timing.cjs');

const grounding = 'Resolve I from the original speaker and you from the addressee. Keep character, user, shared and third-party plans distinct. We may exclude the addressee. Quotes, suggestions and hypotheticals are not agreements. Prefer direct dialogue over summaries or proposed intent. Resolve relative dates at the speaking turn. A past start or end never proves participation or completion. Leave uncertain facts open.';

// Narrow lexical evidence, never a task extractor. Avoid copying dialogue into
// trailing system text or writing annotations back to history or Hypa.
function evidence(message, now, zone) {
    const speaker = message.role === 'char' ? 'character' : message.role === 'user' ? 'user' : 'unknown';
    const row = { speaker };
    const t = message.time;
    if (!Number.isSafeInteger(t) || t<=0 || t>now) return {...row, localTime:null};
    row.localTime = outreachClock(t,zone).local;
    row.minutesAgo = Math.floor((now-t)/60000);
    const text = cueText(message.data);
    if (/\?|\b(if|maybe|might|could|should|would|suggest|unless|perhaps|not|never)\b|^(let's|what about)\b/.test(text)) {
        row.agreement = 'uncertain';
        return row;
    }
    const plan = /^(i|we|he|she|they)(?:'ll| will| am going to|'m going to|'re going to) [^.!?;"\n]+[.!]?$/.exec(text);
    if (!plan) return row;
    row.planSubject = plan[1]==='i' ? speaker : plan[1]==='we'
        ? (/\b(?:you and i|the two of us)\b/.test(text) ? 'possibly shared' : 'speaker and unspecified others')
        : 'third party or unresolved';
    // Only ground a simple explicit window. Other language stays with the
    // ordinary model, which can inspect the original speaker and utterance.
    const clock = / (today|tomorrow)?\s*at (1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)(?: for (\d{1,3}) (minutes?|hours?))?[.!]?$/.exec(text);
    if (!clock || /\b(?:yesterday|next|on|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.test(text)) return row;
    const start = wallTime(t,zone,Number(clock[2])%12+(clock[4]==='pm'?12:0),Number(clock[3]||0),clock[1]==='tomorrow',clock[1]==='today');
    if (!start || (!clock[1] && outreachClock(start,zone).local.slice(0,10)!==row.localTime.slice(0,10))) return row;
    const end = clock[5] ? start+Number(clock[5])*(clock[6].startsWith('hour')?3600000:60000) : null;
    row.plannedStart = outreachClock(start,zone).local;
    row.plannedWindow = now<start ? 'upcoming' : !end ? 'start reached, end unknown' : now<end ? 'within planned interval' : 'past planned interval';
    return row;
}


const premise = 'The character lives between DMs. They can bring a new thought or small fictional experience of their own, consistent with their world. Shared history, user actions and real capabilities require evidence. Never turn an imagined possibility into a shared memory.';
const contactRule = 'Return to a subject only with a specific new contribution. Remembering it alone adds nothing.';
const distinct = 'The character already sent completedContacts and priorOutreachToAvoid. These are exclusions, even if memory still presents one as a wish or open question. Would the same reply fit? Leave that question, joke, premise or invitation and its paraphrases alone. Choose a different motive unless there is a concrete development or due commitment. Silence implies neither rejection nor an obligation to reply.';

function occasion(payload, now, zone) {
    const requested = ['absolute-request','relative-request','fuzzy-request'].includes(payload.anchorKind);
    if (requested) return {
        kind:payload.anchorKind,
        requestedTime:payload.requestedAt ? outreachClock(payload.requestedAt,zone).local : undefined,
        priority:payload.requestedAt > now ? 'Wait for the requested check.' : 'The user asked to be contacted now. Make the check-in itself the message. No unrelated topic.',
    };
    if (payload.anchorKind==='temporary-hold') return {kind:payload.anchorKind, holdEnded:payload.requestedAt ? outreachClock(payload.requestedAt,zone).local : undefined};
    if (!payload.automatic) return {kind:'manual',description:payload.description};
    // Reconstruct at dispatch. Old pending events still carry earlier prose.
    return {kind:payload.anchorKind || 'follow-up'};
}

// Match send receipts to the current text, never reconstruct a deleted message
// from a decision. Carry a bounded excerpt even when older turns roll out of
// the recent window or Hypa compresses them.
function contactHistory(chat, sentIds, now, zone) {
    const recent = [], contacts = [], older = [], comparison = [], linked = new Set();
    let unanswered = true;
    for (let i=chat.message.length-1; i>=0; i--) {
        const m=chat.message[i];
        if (m.disabled==='allBefore') break;
        if (m.disabled || m.isComment) continue;
        if (recent.length<32) recent.unshift(m);
        if (m.role==='user') unanswered=false;
        if (m.role!=='char' || !(m.proactive || sentIds.has(m.chatId))) continue;
        const text=String(m.data || '').trim();
        if (!text) continue;
        linked.add(m);
        comparison.push({text,unanswered});
        const current=contacts.length<3 && (unanswered || !m.time || now-m.time<=86400000);
        const limit=current ? 240 : 140;
        const row={speaker:'character',unanswered,localTime:evidence(m,now,zone).localTime,
            text:text.length>limit ? text.slice(0,limit-1)+'…' : text};
        if (current) contacts.unshift(row);
        else older.push(row);
        if (comparison.length>=128) break;
    }
    return {recent, contacts, older, comparison, linked};
}

// A decision sometimes supplies dialogue about a plan as if it were still
// upcoming. Do not pass a question about that expired clock as a fresh cue.
function staleQuestion(topic, turns, today) {
    if (!topic?.includes('?') || /\b(tomorrow|next|yesterday|was|were|did|went|earlier|last|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(topic)) return false;
    const clocks=topic.toLowerCase().matchAll(/\b(1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)\b/g);
    for (const [,h,m,meridian] of clocks) {
        const hour=Number(h)%12+(meridian==='pm' ? 12 : 0);
        const hhmm=String(hour).padStart(2,'0')+':'+(m || '00');
        if (turns.some(t=>t.plannedWindow==='past planned interval' && t.plannedStart.startsWith(today+' '+hhmm))) return true;
    }
    return false;
}

function generationContext(chat, decision, payload, now, timezone, unanswered, history) {
    const {recent,contacts,older=[]}=history || contactHistory(chat,new Set(),now,timezone);
    const opportunity=occasion(payload,now,timezone);
    const recentTurns=recent.slice(-8).map(m=>evidence(m,now,timezone));
    const plan=recentTurns.findLast(row=>row.plannedWindow && ['character','user'].includes(row.planSubject));
    const planCue=plan ? 'If relevant, the latest timed plan belongs to ' +
        (plan.planSubject==='character' ? 'you, the character' : 'the user') +
        ' (' + plan.plannedWindow + '). Keep its outcome open.' : '';
    const localTime=outreachClock(now,timezone).local;
    const stale=staleQuestion(decision.intent?.topic,recentTurns,localTime.slice(0,10));
    const circumstance = [
        grounding, opportunity.priority || 'Honor due commitments first. ' + premise,
        contactRule, contacts.length || older.length || unanswered ? distinct : '',
        'There is no new incoming message to answer. Initiate in the character’s voice. The intent is a cue, not a script or evidence. Lead with the actual idea or question. Frame imagined situations as possibilities. Output just the DM.',
        opportunity.priority ? 'This DM fulfills the request now. Check in with the user directly rather than acknowledging or promising future contact.' : planCue,
        stale ? 'The planned time has passed. A personal plan alone establishes no shared appointment. Choose a fresh opening.' : '',
    ].filter(Boolean).join(' ');
    return {
        circumstance, localTime, timezone,
        recentTurns,
        unanswered, completedContacts:contacts.length ? contacts : undefined,
        priorOutreachToAvoid:opportunity.priority ? undefined : olderExamples(older,decision.intent?.topic || decision.reason),
        requestedCheck:opportunity.requestedTime,
        ...(opportunity.priority || stale ? {} : decision.intent ? { intent:decision.intent } : { reason:decision.normalizations?.includes('reason-missing') ? opportunity.description : decision.reason }),
    };
}
module.exports = { distinct, grounding, premise, contactRule, evidence, occasion, contactHistory, generationContext };
