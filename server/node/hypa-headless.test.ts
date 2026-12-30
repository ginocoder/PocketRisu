import { describe, it, expect } from 'vitest'
import { createHypaV3 } from '../../src/ts/process/memory/hypav3Core'
import { createHypaV3Preset } from '../../src/ts/process/memory/hypav3Preset'

function createRuntime(label: string) {
    const preset = createHypaV3Preset(label, { recentMemoryRatio: 1, similarMemoryRatio: 0 })
    const room: any = { id: label, memoryPresetId: 'memory', message: [], hypaV3Data: { summaries: [{ text: label + ': exam tomorrow', chatMemos: ['m0'], isImportant: true, tags: ['event'] }] } }
    const char: any = { chaId: label, chats: [room], chatPage: 0 }
    const db: any = { memoryPresetId: 'memory', memoryPresets: [{ id: 'memory', name: label, canon: { source: 'hypaV3', settings: preset.settings, budget: 1 }, blocks: [] }], maxResponse: 1024 }
    const requests: any[] = []
    const core = createHypaV3({
        getDatabase: () => db, getCurrentCharacter: () => char, getCurrentChat: () => room,
        HypaProcesser: class {}, HypaProcessorV2: class {},
        similarity: () => 1, contextHash: () => 'fixture', getPersistedHypaVector: async () => undefined, setPersistedHypaVector: async () => {},
        isContextModel: () => false, getContextProvider: () => { throw Error('Unexpected embedding'); },
        parseChatML: () => null,
        requestChatData: async (...args: any[]) => { requests.push(args); return { type: 'success', result: label + ' summary' }; },
        resolveChatMaxResponseTokens: () => 1024, resolveClassicModelId: () => 'fixture-deepseek',
        chatCompletion: async () => { throw Error('Local inference disabled'); }, unloadEngine: async () => {},
        hypaV3ProgressStore: { set() {} }, random: () => 0.5,
    } as any)
    return { core, room, char, requests }
}

describe('Hypa V3 shared core in a Node process without browser globals', () => {
    it('isolates character state across concurrent runtimes and retains summary metadata', async () => {
        expect(typeof window).toBe('undefined')
        const a = createRuntime('character-a'); const b = createRuntime('character-b')
        const chats = [{ role: 'user', content: 'exam tomorrow', memo: 'm0' }, { role: 'assistant', content: 'what time?', memo: 'm1' }]
        const tokenizer = { tokenizeChat: async (chat: any) => chat.content.length + 3 }
        const [first, second] = await Promise.all([a.core.hypaMemoryV3(structuredClone(chats) as any, 1100, 16000, a.room, a.char, tokenizer as any), b.core.hypaMemoryV3(structuredClone(chats) as any, 1100, 16000, b.room, b.char, tokenizer as any)])
        expect(first.memory?.summaries[0]).toMatchObject({ text: 'character-a: exam tomorrow', chatMemos: ['m0'], tags: ['event'] })
        expect(second.memory?.summaries[0].text).toBe('character-b: exam tomorrow')
        expect(first.chats[0].content).toContain('character-a')
        expect(JSON.stringify(first)).not.toContain('character-b')
        expect(a.requests).toEqual([])
    })
    it('uses the injected summary provider without touching browser selection or local models', async () => {
        const runtime = createRuntime('character')
        const result = await runtime.core.summarize([{ role: 'user', content: '[Image observation]\nA spruce house\n[/Image observation]' }])
        expect(result).toBe('character summary')
        expect(runtime.requests[0][1]).toBe('memory')
        expect(runtime.requests[0][0].formated).toEqual(expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining('A spruce house') })]))
    })
})
