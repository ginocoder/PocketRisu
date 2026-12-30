import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
const { createProactivity, policyGate, localTime, DEFAULT_POLICY } = require('./proactivity.cjs')

function fixture(options: any = {}) {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE messages (operation_id TEXT PRIMARY KEY, body TEXT NOT NULL)')
    let time = Date.parse('2026-11-18T18:00:00Z'); let decisions = 0; let generations = 0
    const context = { revision: 'r1', active: false, lastActivityAt: time - 86400_000, sentToday: 0, unanswered: 0 }
    let commitFails = false
    const args = {
        db, now: () => time, policy: { timezone: 'America/Chicago' },
        loadContext: async () => ({ ...context }),
        decide: async () => { decisions++; return { send: true, reason: 'Follow up on a synthetic appointment', priority: 'normal' } },
        pipeline: { kind: 'shared-character-pipeline', generate: async () => { generations++; return { message: 'how did it go?', hypaV3Data: { summaries: [] } } } },
        commit: ({ operationId, result, expectedRevision }: any) => {
            if (commitFails) throw Error('disk refused')
            if (expectedRevision !== context.revision) throw Error('revision conflict')
            db.prepare('INSERT INTO messages VALUES (?, ?)').run(operationId, JSON.stringify(result))
        }, ...options,
    }
    const service = createProactivity(args)
    const event = { id: 'exam-followup', characterId: 'character', chatId: 'chat', dueAt: time, expiresAt: time + 86400_000 }
    const state = () => db.prepare('SELECT * FROM proactive_events WHERE id = ?').get(event.id) as any
    return { db, args, service, context, event, state, setTime: (n: number) => { time = n }, counts: () => ({ decisions, generations }), failCommit: (value: boolean) => { commitFails = value } }
}

describe('background proactivity with synthetic generation adapter', () => {
    it('processes a due event once without a browser or a fabricated user message', async () => {
        const f = fixture()
        try {
            f.service.schedule(f.event); f.service.schedule(f.event)
            await Promise.all([f.service.tick(), f.service.tick()]); await f.service.tick()
            expect(f.counts()).toEqual({ decisions: 1, generations: 1 })
            expect(f.state().status).toBe('sent'); expect(f.state().checkpoint).toBeNull()
            expect(f.db.prepare('SELECT * FROM messages').all()).toHaveLength(1)
            expect(JSON.parse((f.db.prepare('SELECT body FROM messages').get() as any).body).hypaV3Data).toEqual({ summaries: [] })
        } finally { f.db.close() }
    })
    it('rejects reusing an operation ID for a different conversation or opportunity', () => {
        const f = fixture()
        try {
            f.service.schedule(f.event)
            expect(() => f.service.schedule({ ...f.event, chatId: 'another-chat' })).toThrow('EVENT_ID_CONFLICT')
            expect(() => f.service.schedule({ ...f.event, payload: { description: 'changed' } })).toThrow('EVENT_ID_CONFLICT')
            expect(f.state().chat_id).toBe('chat')
        } finally { f.db.close() }
    })
    it('keeps the actual provenance cancellation reason and makes no inference call', async () => {
        const f = fixture({ loadContext: async () => ({ revision: null, cancellationReason: 'superseded-by-new-message' }) })
        try { f.service.schedule(f.event); await f.service.tick(); expect(f.state()).toMatchObject({status:'cancelled',reason_code:'superseded-by-new-message'}); expect(f.counts()).toEqual({decisions:0,generations:0}) }
        finally { f.db.close() }
    })
    it('explains expiry after cooldown without treating it as inference failure', async () => {
        const f = fixture()
        Object.assign(f.context, {lastProactiveAt:f.event.dueAt-1})
        try {
            f.service.schedule({...f.event,expiresAt:f.event.dueAt+1000}); await f.service.tick()
            expect(f.state().reason_code).toBe('cooldown')
            f.setTime(f.event.dueAt+900001); await f.service.tick()
            expect(f.state()).toMatchObject({status:'expired',reason_code:'expired-after-cooldown'})
            expect(f.counts()).toEqual({decisions:0,generations:0})
        } finally {f.db.close()}
    })
    it('accepts no-send as a terminal result and never invokes generation', async () => {
        let generated = false
        const f = fixture({ decide: async () => ({ send: false, reason: 'Nothing relevant', priority: 'normal' }), pipeline: { kind: 'shared-character-pipeline', generate: async () => { generated = true } } })
        try { f.service.schedule(f.event); await f.service.tick(); await f.service.tick(); expect(f.state().status).toBe('declined'); expect(generated).toBe(false) }
        finally { f.db.close() }
    })
    it('suppresses active users, cooldowns, daily caps, and unanswered outreach before inference', async () => {
        for (const extra of [{ active: true }, { lastProactiveAt: Date.parse('2026-11-18T17:59:00Z') }, { sentToday: 2 }, { unanswered: 1 }]) {
            const f = fixture(); Object.assign(f.context, extra)
            try { f.service.schedule(f.event); await f.service.tick(); expect(f.counts().decisions).toBe(0); expect(f.state().status).toBe('pending') }
            finally { f.db.close() }
        }
    })
    it('retries persistence from a prepared checkpoint after service recreation, without repeating inference', async () => {
        const f = fixture()
        try {
            f.failCommit(true); f.service.schedule(f.event); await f.service.tick()
            expect(f.state().status).toBe('prepared'); expect(f.db.prepare('SELECT * FROM messages').all()).toHaveLength(0)
            f.failCommit(false); f.setTime(f.event.dueAt + 2001); await createProactivity(f.args).tick()
            expect(f.counts()).toEqual({ decisions: 1, generations: 1 }); expect(f.state().status).toBe('sent')
        } finally { f.db.close() }
    })
    it('backs off and bounds commit retries while retaining the generated checkpoint', async () => {
        const f = fixture()
        try {
            f.failCommit(true); f.service.schedule(f.event); await f.service.tick()
            const first = f.state(); await f.service.tick()
            expect(f.state().commit_attempts).toBe(1)
            for (let n = 0; n < 4; n++) { f.setTime(f.state().due_at + 1); await f.service.tick() }
            expect(f.state()).toMatchObject({ status: 'commit-failed', commit_attempts: 5 })
            expect(f.state().checkpoint).toBe(first.checkpoint)
            f.setTime(f.state().due_at + 1); await f.service.tick()
            expect(f.counts()).toEqual({ decisions: 1, generations: 1 })
        } finally { f.db.close() }
    })
    it('cancels outdated inference if the user changes the chat', async () => {
        const f = fixture()
        f.args.pipeline.generate = async () => { f.context.revision = 'r2'; return { message: 'obsolete' } }
        try { f.service.schedule(f.event); await f.service.tick(); expect(f.state().reason_code).toBe('stale-context'); expect(f.db.prepare('SELECT * FROM messages').all()).toEqual([]) }
        finally { f.db.close() }
    })
    it('honors cancellation during an in-flight decision', async () => {
        let cancel = () => {}
        const f = fixture({ decide: async () => { cancel(); return { send: true, reason: 'stale', priority: 'normal' } } })
        cancel = () => f.service.cancel(f.event.id)
        try { f.service.schedule(f.event); await f.service.tick(); expect(f.state().status).toBe('cancelled'); expect(f.counts().generations).toBe(0) }
        finally { f.db.close() }
    })
    it('will not retry interrupted or failed generation automatically', async () => {
        const f = fixture()
        f.args.pipeline.generate = async () => { throw Error('provider disconnected after possible completion') }
        try { f.service.schedule(f.event); await f.service.tick(); expect(f.state().status).toBe('uncertain'); expect(f.state().failure_code).toBe('GENERATION_ERROR_UNCLASSIFIED'); await f.service.tick(); expect(f.db.prepare('SELECT * FROM messages').all()).toEqual([]) }
        finally { f.db.close() }
    })
    it('never repeats a decision interrupted by a process restart', async () => {
        const f = fixture()
        try {
            f.service.schedule(f.event)
            f.db.prepare("UPDATE proactive_events SET status = 'deciding' WHERE id = ?").run(f.event.id)
            await f.service.tick()
            expect(f.state().status).toBe('uncertain')
            expect(f.counts()).toEqual({ decisions: 0, generations: 0 })
        } finally { f.db.close() }
    })
    it('fails closed when the full character pipeline is unavailable or decisions are malformed', async () => {
        for (const options of [{ pipeline: null }, { decide: async () => ({ send: 'yes' }) }]) {
            const f = fixture(options)
            try { f.service.schedule(f.event); await f.service.tick(); expect(['blocked', 'failed']).toContain(f.state().status); expect(f.counts().generations).toBe(0) }
            finally { f.db.close() }
        }
    })
})

it('uses IANA local dates and hours across DST, including quiet hours crossing midnight', () => {
    const policy = { ...DEFAULT_POLICY, timezone: 'America/Chicago' }
    expect(localTime(Date.parse('2026-11-01T06:30:00Z'), policy.timezone)).toEqual({ day: '2026-11-01', hour: 1 })
    expect(localTime(Date.parse('2026-11-01T07:30:00Z'), policy.timezone)).toEqual({ day: '2026-11-01', hour: 1 })
    expect(policyGate({ active: false, lastActivityAt: 0 }, policy, Date.parse('2026-11-19T04:30:00Z'))).toBe('quiet-hours')
    expect(policyGate({ active: false, lastActivityAt: 0 }, policy, Date.parse('2026-11-19T14:00:00Z'))).toBeNull()
})
