import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHypaV3Preset } from './hypav3Preset'

const state = vi.hoisted(() => ({ db: null as any, char: null as any, room: null as any, requests: [] as any[] }))
vi.mock('src/ts/parser/parser.svelte', () => ({ risuChatParser: (value: string) => value }))
vi.mock('src/ts/storage/database.svelte', () => ({ getDatabase: () => state.db, getCurrentCharacter: () => state.char, getCurrentChat: () => state.room }))
vi.mock('../request/request', () => ({ requestChatData: async (arg: any) => { state.requests.push(arg); return { type: 'success', result: '<Thoughts>ignored</Thoughts>Summary of the synthetic appointment.' } } }))
vi.mock('../request/modelPresetBinding', () => ({ resolveChatMaxResponseTokens: () => 1024, resolveClassicModelId: () => 'synthetic-deepseek' }))
vi.mock('../webllm', () => ({ chatCompletion: async () => 'local synthetic summary', unloadEngine: async () => {} }))
vi.mock('src/ts/stores.svelte', () => ({ hypaV3ProgressStore: { set() {} } }))
vi.mock('./hypamemory', () => ({ HypaProcesser: class {}, similarity: () => 1, contextHash: () => 'hash', getPersistedHypaVector: async () => null, setPersistedHypaVector: async () => {} }))
vi.mock('./hypamemoryv2', () => ({ HypaProcessorV2: class {} }))
vi.mock('./contextualEmbedding', () => ({ isContextModel: () => false, getContextProvider: () => { throw Error('Unexpected contextual embedding') } }))

import { hypaMemoryV3, summarize } from './hypav3'
const tokenizer = { tokenizeChat: async (chat: any) => chat.content.length + 3 }

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const preset = createHypaV3Preset('Synthetic preserved configuration', { recentMemoryRatio: 1, similarMemoryRatio: 0, memoryTokensRatio: 0.2 })
    state.room = { id: 'chat', message: [], memoryPresetId: 'preset' }
    state.char = { chaId: 'character', chatPage: 0, chats: [state.room] }
    state.db = { maxResponse: 1024, hypaModel: 'custom', supaMemoryKey: '', memoryPresetId: 'preset', memoryPresets: [{ id: 'preset', name: preset.name, canon: { source: 'hypaV3', budget: 1, settings: preset.settings }, blocks: [] }] }
    state.requests = []
})

describe('Hypa V3 preserved algorithm baseline', () => {
    for (const experimental of [false, true]) {
        it(`preserves memory and memo references with implementation ${experimental ? 'experimental' : 'classic'}`, async () => {
            state.db.memoryPresets[0].canon.settings.useExperimentalImpl = experimental
            state.room.hypaV3Data = { summaries: [{ text: 'An exam is expected tomorrow.', chatMemos: ['m0'], isImportant: true, tags: ['exam'], categoryId: 'events' }], categories: [{ id: 'events', name: 'Events' }] }
            const chats = [{ role: 'user', content: 'My exam is tomorrow.', memo: 'm0' }, { role: 'assistant', content: 'what time?', memo: 'm1' }, { role: 'user', content: 'nine', memo: 'm2' }]
            const result = await hypaMemoryV3(chats as any, 1100, 16000, state.room, state.char, tokenizer as any)
            expect(result).toMatchSnapshot()
            expect(state.requests).toHaveLength(0)
        })
    }
    it('uses the existing summary request and removes thought blocks without changing stored memo links', async () => {
        const result = await summarize([{ role: 'user', content: 'synthetic image observation: a spruce house', memo: 'image-message' }])
        expect({ result, requests: state.requests }).toMatchSnapshot()
    })
    it('summarizes an over-budget synthetic conversation with the 16K context and 1024 output reservation', async () => {
        const chats = Array.from({ length: 20 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `synthetic turn ${index} ` + 'x'.repeat(1400), memo: `m${index}` }))
        const result = await hypaMemoryV3(chats as any, chats.reduce((n, chat) => n + chat.content.length + 3, 1024), 16000, state.room, state.char, tokenizer as any)
        // Snapshot all preserved IDs/order and summary calls, without repeating
        // long filler paragraphs in the repository.
        expect({ error: result.error, tokens: result.currentTokens, chats: result.chats.map(c => ({ ...c, content: c.content.startsWith('synthetic turn') ? c.content.slice(0, 20) : c.content })), memory: result.memory, summaryRequests: state.requests.length }).toMatchSnapshot()
        expect(state.requests.length).toBeGreaterThan(0)
    })
})

it.each([false,true])('keeps maintenance requests and newly appended records equivalent under pressure (experimental %s)',async experimental => {
    state.db.memoryPresets[0].canon.settings.useExperimentalImpl = experimental
    const chats = Array.from({length:20},(_,i) => ({role:i%2?'assistant':'user',memo:'m'+i,content:'test '+i+'x'.repeat(1400)}))
    const tokens = chats.reduce((n,m) => n+m.content.length+3,1024)
    const run = (adaptive:boolean) => hypaMemoryV3(chats as any,tokens,16000,state.room,state.char,tokenizer as any,
        adaptive ? {semantic:new Map()} : undefined)
    const legacy = await run(false)
    const calls = state.requests.length
    expect(calls).toBeGreaterThan(0)
    const adaptive = await run(true)
    expect(adaptive.memory.summaries).toEqual(legacy.memory.summaries)
    expect(state.requests).toHaveLength(2*calls)
})
