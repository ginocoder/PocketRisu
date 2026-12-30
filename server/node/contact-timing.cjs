const { outreachClock } = require('./outreach-clock.cjs');
const minute = 60000;
const day = 1440 * minute;

// Resolve civil minutes against the offsets on both sides of a possible DST
// transition. A gap moves forward by the gap. A fold uses the first future match.
function wallTime(source, zone, hour, minutes, tomorrow = false, today = false) {
    const local = outreachClock(source, zone).local;
    const midnight = Date.parse(local.slice(0,10) + 'T00:00Z');
    const offset = ms => Date.parse(outreachClock(ms, zone).local.slice(0,19).replace(' ','T')+'Z') - ms;
    for (let d = Number(tomorrow); d <= Number(!today); d++) {
        const wall = midnight + d*day + (hour*60+minutes)*minute;
        const choices = [...new Set([offset(wall-day), offset(wall+day)])].map(delta=>wall-delta).sort((a,b)=>a-b);
        const exact = choices.filter(t=>t+offset(t)===wall);
        const match = (exact.length ? exact : choices.slice(-1)).find(t=>t>=source);
        if (match !== undefined) return match;
    }
    return null;
}

function duration(text) {
    const m = /^(\d{1,4})\s*(minutes?|mins?|hours?|hrs?)$/.exec(text);
    if (!m) return null;
    const ms = Number(m[1]) * minute * (/^h/.test(m[2]) ? 60 : 1);
    return ms > 0 && ms <= 7*day ? ms : null;
}

function cueText(data) {
    return String(data).toLowerCase().replaceAll('’',"'")
        .replace(/\s*\[[^\]\n]*\d:\d\d[^\]\n]*\]\s*$/, '').trim();
}

function directive(message, zone) {
    if (message.role !== 'user' || !Number.isSafeInteger(message.time) || message.time <= 0) return null;
    // Match direct requests only, never quoted dialogue or a character promise.
    if (String(message.data).length > 2000) return null;
    const text = cueText(message.data);
    let result = null;
    for (const part of text.split(/(?:[!;\n]|\.(?=\s)|,?\s+(?:but|actually|instead)\s+)/)) {
        const s = part.trim().replace(/^[, ]+|[.!?, ]+$/g,'').replace(/^(?:(?:please|actually|instead|can you|could you|would you)[, ]+)+/,'').replace(/,? please$/,'');
        if (/^(?:cancel (?:that|the|my) (?:check[ -]?in|reminder|callback)|never mind|nevermind|cancel that)$/.test(s)) result = {kind:'cancel'};
        if (/^(?:i(?:'ll| will) (?:text|message|ping|contact) you when i'm ready|(?:don't|do not) (?:text|message|ping|contact) me(?: (?:again|until i .+))?|leave me alone)$/.test(s)) result = {kind:'pause'};
        const hold = /^(?:don't|do not) (?:text|message|ping|contact) me for (.+)$/.exec(s);
        if (hold) {
            const delay = duration(hold[1]) ?? (/^(?:a (?:bit|little while|while)|some time|a little bit)$/.test(hold[1]) ? 30*minute : null);
            if (delay) result = {kind:'temporary-hold', at:message.time+delay};
        }
        const request = /^(?:check (?:back|in)(?: (?:on|with) me)?|(?:text|message|ping|contact) me|remind me) (.+)$/.exec(s);
        const until = /^(?:don't|do not) (?:text|message|ping|contact) me until (.+)$/.exec(s);
        if (!request && !until) continue;
        const when = until ? 'at '+until[1] : request[1];
        const delay = when.startsWith('in ') && duration(when.slice(3));
        if (delay) result = {kind:'relative-request',at:message.time+delay};
        if (/^(?:in a (?:bit|little while|while)|shortly)$/.test(when)) result = {kind:'fuzzy-request'};
        const clock = /^(?:(today|tomorrow) )?at (\d{1,2})(?::([0-5]\d))?\s*(am|pm)?(?: (today|tomorrow))?$/.exec(when);
        if (clock && !(clock[1] && clock[5])) {
            const h = Number(clock[2]), date = clock[1] || clock[5];
            if (clock[4] ? h<1 || h>12 : !clock[3] || h>23) continue;
            const hour = clock[4] ? h%12 + (clock[4]==='pm'?12:0) : h;
            const at = wallTime(message.time, zone, hour, Number(clock[3]||0), date==='tomorrow', date==='today');
            if (at !== null) result = {kind:until ? 'temporary-hold' : 'absolute-request',at};
        }
    }
    return result;
}
module.exports = { directive, wallTime, cueText };
