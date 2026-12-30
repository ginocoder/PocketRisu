import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
const { createChangeFeed } = require('./change-feed.cjs')
const { createChatWriteJournal } = require('./chat-write-journal.cjs')

describe('durable chat changes', () => {
    it('replays across recreation, excludes the originating device, and resyncs trimmed cursors', () => {
        const db = new Database(':memory:')
        const feed = createChangeFeed(db, { retention: 2 }); const initial = feed.cursor()
        feed.record({ characterId: 'c', chatId: 't', origin: 'a' })
        expect(feed.since(initial, 'a').changes).toEqual([])
        expect(createChangeFeed(db).since(initial, 'b').changes).toHaveLength(1)
        feed.record({ characterId: 'c', chatId: 't' }); feed.record({ characterId: 'c', chatId: 't' })
        expect(feed.since(initial).reset).toBe(true)
        const current = feed.cursor(); feed.reset()
        expect(feed.since(current).reset).toBe(true)
        expect(feed.since({ ...feed.cursor(), sequence: 999 }).reset).toBe(true)
        db.close()
    })
    it('commits events atomically with accepted chat writes and exposes no content', () => {
        const db = new Database(':memory:'); const feed = createChangeFeed(db); const initial = feed.cursor()
        const journal = createChatWriteJournal(db, { onAccept: (event: any) => feed.record(event) })
        expect(() => db.transaction(() => { journal.accept('c', 't', Buffer.from('private content')); throw Error('commit failed') })()).toThrow()
        expect(feed.since(initial).changes).toEqual([]); expect(journal.entries()).toEqual([])
        journal.accept('c', 't', Buffer.from('private content'))
        expect(feed.since(initial).changes).toEqual([{ id: 1, kind: 'chat', characterId: 'c', chatId: 't' }])
        db.close()
    })
})
