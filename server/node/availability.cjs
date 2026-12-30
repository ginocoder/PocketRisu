// Confirmed owner-entered rules only. Silence/slow replies never create a rule.
function validateAvailability(input = []) {
    if (!Array.isArray(input) || input.length > 32) throw Error('INVALID_AVAILABILITY');
    const ids = new Set();
    return input.map(rule => {
        if (!rule || typeof rule.id !== 'string' || !rule.id || rule.id.length > 100 || ids.has(rule.id) || typeof rule.label !== 'string' || !rule.label.trim() || rule.label.length > 100) throw Error('INVALID_AVAILABILITY');
        ids.add(rule.id);
        if (rule.expiresAt !== undefined && (!Number.isSafeInteger(rule.expiresAt) || rule.expiresAt < 0)) throw Error('INVALID_AVAILABILITY');
        const expiry = rule.expiresAt === undefined ? {} : {expiresAt:rule.expiresAt};
        if (rule.kind === 'dated' && Number.isSafeInteger(rule.startAt) && Number.isSafeInteger(rule.endAt) && rule.startAt >= 0 && rule.endAt > rule.startAt && rule.endAt - rule.startAt <= 31 * 86400000) return { ...expiry, id:rule.id, label:rule.label, kind:'dated', startAt:rule.startAt, endAt:rule.endAt };
        if (rule.kind === 'weekly' && Array.isArray(rule.days) && rule.days.length > 0 && rule.days.length <= 7 && new Set(rule.days).size === rule.days.length && rule.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6) && /^([01]\d|2[0-3]):[0-5]\d$/.test(rule.start) && /^([01]\d|2[0-3]):[0-5]\d$/.test(rule.end) && rule.start !== rule.end) return { ...expiry, id:rule.id, label:rule.label, kind:'weekly', days:[...rule.days], start:rule.start, end:rule.end };
        throw Error('INVALID_AVAILABILITY');
    });
}
function busyRules(rules, timezone, now) {
    if (!rules?.length) return [];
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(part => [part.type,part.value]));
    const day = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`).getUTCDay();
    const minute = Number(p.hour)*60 + Number(p.minute);
    const minutes = value => Number(value.slice(0,2))*60 + Number(value.slice(3));
    return rules.filter(rule => {
        if (rule.expiresAt !== undefined && now >= rule.expiresAt) return false;
        if (rule.kind === 'dated') return now >= rule.startAt && now < rule.endAt;
        const start = minutes(rule.start), end = minutes(rule.end);
        return start < end ? rule.days.includes(day) && minute >= start && minute < end
            : (rule.days.includes(day) && minute >= start) || (rule.days.includes((day+6)%7) && minute < end);
    });
}
function availabilityRetryAt(rules, timezone, now) {
    // Real instants are tested against civil time, including skipped/repeated DST
    // hours. Jump past active dated blocks; weekly boundaries are minute-granular.
    let time = Math.floor(now / 60000)*60000 + 60000;
    const limit = now + 8*86400000;
    while (time <= limit) {
        const active = busyRules(rules,timezone,time);
        if (!active.length) return time;
        time = Math.max(time + 60000, ...active.filter(rule=>rule.kind==='dated').map(rule=>rule.endAt));
    }
    return now + 86400000; // Fully blocked week: bounded policy re-evaluation.
}
module.exports = { validateAvailability, busyRules, availabilityRetryAt };
