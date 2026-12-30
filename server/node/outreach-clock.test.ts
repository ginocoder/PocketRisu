import { test, expect } from 'vitest'
const { outreachClock } = require('./outreach-clock.cjs')
test('gives the local calendar date rather than the next UTC day', () => {
    expect(outreachClock(Date.parse('2026-11-20T01:00:00Z'), 'America/Chicago')).toEqual({
        local: '2026-11-19 19:00:00 GMT-06:00', timezone: 'America/Chicago', utc: '2026-11-20T01:00:00.000Z',
    })
})
test('distinguishes repeated local hours by UTC offset across DST', () => {
    expect(outreachClock(Date.parse('2026-11-01T06:30:00Z'), 'America/Chicago').local).toBe('2026-11-01 01:30:00 GMT-05:00')
    expect(outreachClock(Date.parse('2026-11-01T07:30:00Z'), 'America/Chicago').local).toBe('2026-11-01 01:30:00 GMT-06:00')
    expect(outreachClock(Date.parse('2026-11-20T00:00:00Z'), 'UTC').local).toBe('2026-11-20 00:00:00 GMT+00:00')
})
