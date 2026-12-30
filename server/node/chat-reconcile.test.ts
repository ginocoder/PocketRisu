import { describe, it, expect } from 'vitest'
import { createChatReconciler } from '../../src/ts/sync/chatReconcile'

const batch: any = { epoch: 'e', sequence: 1, reset: false, changes: [{ id: 1, kind: 'chat', characterId: 'c', chatId: 't' }] }
function fixture() {
    let clean = true; let accepted = 0; let fetched = 0
    const characters: any[] = [{ chaId: 'c', chats: [{ id: 't', name: 'Local chat name', lastDate: 1, message: [{ data: 'old' }] }] }]
    const runtime = {
        characters: () => characters, clean: () => clean,
        fetchRemote: async () => { fetched++; return { chat: { id: 't', name: 'Server body name', lastDate: 2, message: [{ data: 'new', time: 123, chatId: 'm' }], hypaV3Data: { summaries: [{ text: 'new memory' }] } }, accept: () => { accepted++ } } },
        apply: async (character: any, index: number, chat: any) => { character.chats[index] = chat },
    }
    return { characters, runtime, dirty: () => { clean = false }, counts: () => ({ accepted, fetched }) }
}
describe('remote chat refresh without discarding local work', () => {
    it('refreshes messages and Hypa state, preserving root stub metadata and timestamps', async () => {
        const f = fixture(); const reconcile = createChatReconciler(f.runtime)
        expect(await reconcile(batch)).toBe(true)
        expect(f.characters[0].chats[0]).toMatchObject({ name: 'Local chat name', lastDate: 1, message: [{ data: 'new', time: 123, chatId: 'm' }], hypaV3Data: { summaries: [{ text: 'new memory' }] } })
        expect(f.counts()).toEqual({ fetched: 1, accepted: 1 })
    })
    it('does not fetch or acknowledge while a local edit or generation is pending', async () => {
        const f = fixture(); f.dirty()
        expect(await createChatReconciler(f.runtime)(batch)).toBe(false)
        expect(f.characters[0].chats[0].message).toEqual([{ data: 'old' }])
        expect(f.counts()).toEqual({ fetched: 0, accepted: 0 })
    })
    it('does not advance the write precondition when a local edit happens during the fetch', async () => {
        const f = fixture(); const fetch = f.runtime.fetchRemote
        f.runtime.fetchRemote = async () => { const result = await fetch(); f.dirty(); return result }
        expect(await createChatReconciler(f.runtime)(batch)).toBe(false)
        expect(f.characters[0].chats[0].message).toEqual([{ data: 'old' }])
        expect(f.counts()).toEqual({ fetched: 1, accepted: 0 })
    })
    it('reconciles all hydrated bodies after a replay gap without creating missing chats', async () => {
        const f = fixture()
        expect(await createChatReconciler(f.runtime)({ ...batch, reset: true, changes: [] })).toBe(true)
        expect(f.counts().accepted).toBe(1)
        expect(f.characters[0].chats).toHaveLength(1)
    })
})
