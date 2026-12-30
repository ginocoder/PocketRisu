// Explicit, DST-aware time facts: models must not perform timezone arithmetic.
function outreachClock(timestamp, timezone) {
    const date = new Date(timestamp);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
    }).formatToParts(date).map(part => [part.type, part.value]));
    const offset = parts.timeZoneName === 'GMT' ? 'GMT+00:00' : parts.timeZoneName;
    return {
        local: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${offset}`,
        timezone, utc: date.toISOString(),
    };
}
module.exports = { outreachClock };
