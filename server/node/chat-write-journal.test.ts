import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
const { createChatWriteJournal } = require('./chat-write-journal.cjs')

describe('acknowledged chat write journal', () => {
  it('retires writes atomically with a snapshot and rolls back failed checkpoints', () => {
    const db = new Database(':memory:')
    const journal = createChatWriteJournal(db)
    journal.accept('character', 'chat', Buffer.from('first'))
    journal.accept('character', 'chat', Buffer.from('latest'))
    expect(journal.entries()).toHaveLength(1)
    expect(() => journal.checkpoint({}, () => { throw Error('disk full') })).toThrow('disk full')
    expect(journal.entries()[0].payload.toString()).toBe('latest')
    journal.checkpoint({}, () => {})
    expect(journal.entries()).toEqual([])
    db.close()
  })
  it('keeps only explicitly pending unlisted writes across checkpoints, including deletes', () => {
    const db = new Database(':memory:')
    const keep = new Set(['new-character\0new-chat'])
    const journal = createChatWriteJournal(db, { retainUnlisted: () => keep })
    journal.accept('deleted-character', 'deleted-chat', Buffer.from('deleted'))
    journal.accept('new-character', 'new-chat', Buffer.from('pending'))
    journal.checkpoint({ characters: [] }, () => {})
    expect(journal.entries().map((e: any) => e.chat_id)).toEqual(['new-chat'])
    keep.clear()
    journal.checkpoint({}, () => {})
    expect(journal.entries()).toEqual([])
    db.close()
  })
})
