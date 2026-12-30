import { it, expect, vi, afterEach } from 'vitest'
import Database from 'better-sqlite3'
const { createChatActivity } = require('./chat-activity.cjs')
afterEach(() => vi.useRealTimers())

it('cancels stale background work and preserves a newer browser generation lease', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1000)
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE character_jobs (character_id TEXT, chat_id TEXT, state TEXT, checkpoint TEXT);
        INSERT INTO character_jobs VALUES ('c', 't', 'generating', 'private checkpoint');
        CREATE TABLE proactive_events (character_id TEXT, chat_id TEXT, status TEXT, checkpoint TEXT);
        INSERT INTO proactive_events VALUES ('c', 't', 'prepared', 'private checkpoint')`)
    const activity = createChatActivity(db, true); let handler: any
    activity.register({ post: (_: string, fn: any) => { handler = fn } }, async () => true)
    const res = { json() {}, status() { return this }, end() {} }
    const report = (action: string, generationId: string) => handler({ body: { characterId: 'c', chatId: 't', action, generationId } }, res)
    try {
        await report('begin', 'first'); await report('begin', 'newer'); await report('end', 'first')
        expect(activity.isActive('c', 't', true)).toBe(true)
        expect(db.prepare('SELECT state, checkpoint FROM character_jobs').get()).toEqual({ state: 'cancelled', checkpoint: null })
        expect(db.prepare('SELECT status, checkpoint FROM proactive_events').get()).toEqual({ status: 'cancelled', checkpoint: null })
        await report('end', 'newer'); expect(activity.isActive('c', 't', true)).toBe(false)
        expect(activity.isActive('c')).toBe(true)
        vi.setSystemTime(31_001); expect(activity.isActive('c')).toBe(false)
    } finally { db.close() }
})
