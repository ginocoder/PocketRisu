import { expect, test } from 'vitest'
import { flushSync } from 'svelte'
import { createCharacterMetadataWatcher } from './characterMetadata'

test('remote body replacements do not become root edits, while real metadata changes do', () => {
    const state = $state({ characters: [{ chaId: 'c', name: 'Rin', chatPage: 0, chats: [{ id: 't', name: 'Chat', lastDate: 1, message: [] as any[], hypaV3Data: {} }] }] })
    const changed = createCharacterMetadataWatcher(); let saves = 0
    const stop = $effect.root(() => { $effect(() => { if (changed(state.characters, 0)) saves++ }) })
    try {
        flushSync(); expect(saves).toBe(0)
        state.characters[0].chats[0] = { ...state.characters[0].chats[0], message: [{ data: 'remote user message' }], hypaV3Data: { summaries: [] } }
        flushSync(); expect(saves).toBe(0)
        state.characters[0].chats[0] = { ...state.characters[0].chats[0], message: [{ data: 'remote reply' }] }
        flushSync(); expect(saves).toBe(0)
        state.characters[0].chats[0].name = 'Local rename'; flushSync(); expect(saves).toBe(1)
        state.characters[0].name = 'Local card edit'; flushSync(); expect(saves).toBe(2)
        state.characters[0].chats.push({ id: 't2', name: 'New chat', lastDate: 2, message: [], hypaV3Data: {} }); flushSync(); expect(saves).toBe(3)
    } finally { stop() }
})
