import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createCharacterContext } from '../../src/ts/process/characterContext'
import { createHash } from 'node:crypto'
import { createHeadlessCharacter } from '../../src/ts/headless/characterRuntime'
import { createHypaV3Preset } from '../../src/ts/process/memory/hypav3Preset'

const fixture = (name: string) => JSON.parse(readFileSync(new URL('../../test/fixtures/characters/' + name + '.json', import.meta.url), 'utf8'))
function runtime(withMemory = false, overrides: any = {}) {
    const database = fixture('synthetic-character')
    const requests: any[] = []; const cache = new Map<string, any>()
    if (withMemory) {
        const preset = createHypaV3Preset('Synthetic', { recentMemoryRatio: 1, similarMemoryRatio: 0 })
        database.memoryPresetId = 'memory'; database.memoryPresets = [{ id: 'memory', name: 'Synthetic', canon: { source: 'hypaV3', settings: preset.settings, budget: 1 }, blocks: [] }]
        const chat = database.characters[0].chats[0]
        chat.memoryPresetId = 'memory'; chat.supaMemory = true
        chat.hypaV3Data = { summaries: [{ text: 'Alex has an exam at nine.', chatMemos: ['m0'], isImportant: true, tags: ['exam'] }] }
    }
    const embedding: any = {
        runEmbedding: async () => { throw Error('Unexpected local model') },
        globalFetch: async () => { throw Error('Unexpected network request') },
        makeHashedStorageKey: async (prefix: string, raw: string) => prefix + createHash('sha256').update(raw).digest('hex') + '.json',
        readPersistentJson: async (key: string) => cache.get(key) ?? null,
        readPersistentJsonMany: async () => new Map(),
        writePersistentJson: async (key: string, value: any) => { cache.set(key, value) },
    }
    const request: any = async (arg: any, mode = 'model') => {
        requests.push({ formated: structuredClone(arg.formated), mode, useStreaming: arg.useStreaming, currentCharId: arg.currentChar?.chaId })
        return { type: 'success', result: 'REPLY: yeah, how did the exam go?', model: 'deepseek-ai/DeepSeek-V3.2' }
    }
    const options = { database, characterId: 'character', chatId: 'chat', request, embedding,
        // Match the deterministic baseline tokenizer. Real DeepSeek WASM is
        // exercised separately below; this test isolates algorithm parity.
        encode: async (text: string) => Array.from({ length: Math.ceil(text.length / 4) }, (_, i) => i),
        now: () => Date.parse('2026-11-18T18:00:00Z'), ...overrides,
    }
    return { options, requests }
}

describe('full ordinary character pipeline with every browser closed', () => {
    for (const [label, factory] of [['source', createHeadlessCharacter], ['built bundle', require('./headless-generated/character-runtime.cjs').createHeadlessCharacter]] as const)
    for (const mode of ['balanced', 'strong', 'off']) it(`streams past the display timer in Node without DOM globals (${label}, ${mode})`, async () => {
        expect(typeof globalThis.requestAnimationFrame).toBe('undefined')
        vi.useFakeTimers()
        let requested = false
        const { options } = runtime()
        options.database.streamingDisplayOptimizationMode = mode
        options.request = async () => {
            requested = true
            return { type: 'streaming', result: new ReadableStream({ start(controller) {
                controller.enqueue({ '0': 'REPLY: hello' })
                setTimeout(() => controller.enqueue({ '0': 'REPLY: hello again' }), 300)
                setTimeout(() => controller.close(), 450)
            } }) }
        }
        try {
            const pending = factory(options).generate()
            await vi.waitFor(() => expect(requested).toBe(true))
            // The previous tests closed the stream before its 125ms timer fired.
            await vi.advanceTimersByTimeAsync(200)
            await vi.advanceTimersByTimeAsync(400)
            const result = await pending
            expect(result.messages).toHaveLength(1)
            expect(result.messages[0].data).toBe('hello again')
            expect(result.chat.isStreaming).toBe(false)
            expect(vi.getTimerCount()).toBe(0)
        } finally { vi.useRealTimers() }
    })
    it('resolves unavailable speaker labels without manufacturing a character card',()=>{
        const database=fixture('synthetic-character')
        const createBlankChar=vi.fn(()=>{throw Error('Must not create a card')})
        const context=createCharacterContext({getDatabase:()=>database,selectedCharID:undefined,createBlankChar} as any)
        expect(context.findCharacterNameById('character')).toBe('Rin')
        expect(context.findCharacterNameById('archived-other-character')).toBe('Unknown Character')
        expect(createBlankChar).not.toHaveBeenCalled()
    })
    for (const memory of [false,true]) it(`keeps historical unavailable speaker references readable without changing history (Hypa ${memory})`, async () => {
        const {options,requests}=runtime(memory)
        const chat=options.database.characters[0].chats[0]
        const historical=chat.message.find(message=>message.role==='char')
        historical.saying='archived-other-character'
        options.database.nodeOnlyArchivedCharacters=[{chaId:'archived-other-character',name:'Archived name',trashedAt:0}]
        const original=structuredClone(chat.message)
        const result=await createHeadlessCharacter(options).generate()
        expect(JSON.parse(JSON.stringify(requests))).toEqual(fixture(memory ? 'synthetic-hypa-prompt' : 'synthetic-normal-prompt'))
        expect(result.chat.message.slice(0,original.length)).toEqual(original)
        expect(options.database.characters[0].chats[0].message).toEqual(original)
        expect(result.messages).toHaveLength(1)
        expect(result.messages[0].data).toBe('yeah, how did the exam go?')
    })
    it('names structured-output incompatibility before any transport call', async () => {
        const { options } = runtime(false, {request:undefined})
        options.database.jsonSchemaEnabled = true
        await expect(createHeadlessCharacter(options).generate()).rejects.toThrow('HEADLESS_UNSUPPORTED:json-schema')
    })
    for (const memory of [false, true]) it(`matches the browser prompt, regexes and timestamps (Hypa ${memory})`, async () => {
        expect(typeof window).toBe('undefined')
        const { options, requests } = runtime(memory)
        const service = createHeadlessCharacter(options)
        const result = await service.generate()
        // JSON wire normalization only drops undefined object properties;
        // character wording, roles, ordering, example names and memos compare.
        expect(JSON.parse(JSON.stringify(requests))).toEqual(fixture(memory ? 'synthetic-hypa-prompt' : 'synthetic-normal-prompt'))
        expect(result.messages).toHaveLength(1)
        expect(result.messages[0]).toMatchObject({ role: 'char', data: 'yeah, how did the exam go?', time: options.now() })
        expect(result.chat.message.filter(message => message.role === 'user')).toHaveLength(2)
        expect(options.database.characters[0].chats[0].message).toHaveLength(3)
        if (memory) expect(result.chat.hypaV3Data.summaries[0].tags).toEqual(['exam'])
    })
    it('uses cached-observer adapter output in the same headless DeepSeek character prompt', async () => {
        const { options, requests } = runtime(true)
        const original = options.database.characters[0].chats[0].message.at(-1)
        original.data = 'look at this {{inlay::fixture-image}}'
        const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jucsAAAAASUVORK5CYII='
        options.getInlayAsset = async () => ({ type: 'image', ext: 'png', name: 'fixture', width: 1, height: 1, data: image })
        options.observeImage = async (data: string) => { expect(data).toBe(image); return 'A spruce house with a creeper near the entrance.' }
        const result = await createHeadlessCharacter(options).generate()
        expect(JSON.stringify(requests)).toContain('[Image observation]')
        expect(JSON.stringify(requests)).toContain('A spruce house with a creeper')
        expect(JSON.stringify(requests)).toContain('Alex has an exam at nine.')
        expect(result.chat.message.at(-2).data).toBe(original.data)
        expect(result.messages[0].data).toBe('yeah, how did the exam go?')
    })
    it('rejects unsupported Lua or plugin features before calling a provider', () => {
        const { options, requests } = runtime()
        options.database.plugins = [{ name: 'synthetic-plugin' }]
        expect(() => createHeadlessCharacter(options)).toThrow('HEADLESS_UNSUPPORTED:plugins')
        expect(requests).toEqual([])
    })
    it('does not print CBS function bodies or private prompt fragments in server logs', async () => {
        const { options, requests } = runtime()
        options.database.mainPrompt = '{{#func secret}}synthetic-private-fragment{{/func}}{{call::secret}}'
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
        try {
            await createHeadlessCharacter(options).generate()
            expect(JSON.stringify(requests)).toContain('synthetic-private-fragment')
            expect(JSON.stringify(requests)).not.toContain('{{call::secret}}')
            expect(log).not.toHaveBeenCalled(); expect(debug).not.toHaveBeenCalled()
        } finally { log.mockRestore(); debug.mockRestore() }
    })
    it('loads the identical DeepSeek WASM tokenizer and stable token IDs in Node', async () => {
        const { loadDeepSeekTokenizer } = require('./headless-tokenizer.cjs')
        const tokenizer = await loadDeepSeekTokenizer()
        expect(Array.from(tokenizer.encode('hey nerd, how did the exam go?'))).toEqual([47493, 313, 11351, 14, 1192, 1687, 270, 1708, 807, 33])
    })
})

it('uses the shared OpenAI request formatter with the configured DeepSeek wire model', async () => {
    const { options } = runtime(false, { request: undefined })
    const calls: any[] = []
    options.database.useStreaming = false
    options.database.customModels[0].url = 'https://dialogue.invalid/v1/chat/completions'
    options.database.customModels[0].key = 'synthetic-key'
    options.transport = {
        fetchNative: async () => { throw Error('Unexpected streaming transport') },
        globalFetch: async (url: string, arg: any) => {
            calls.push({ url, body: arg.body, headers: arg.headers })
            return { ok: true, status: 200, headers: {}, data: { choices: [{ message: { content: 'REPLY: yeah, how did the exam go?' } }] } }
        },
    }
    const result = await createHeadlessCharacter(options).generate()
    expect(result.messages[0].data).toBe('yeah, how did the exam go?')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: 'https://dialogue.invalid/v1/chat/completions', body: { model: 'deepseek-ai/DeepSeek-V3.2', max_tokens: 1024, temperature: 0.8, stream: false }, headers: { Authorization: 'Bearer synthetic-key' } })
    // Existing custom-model flags govern role formatting; no new character
    // prompt is introduced by the server adapter.
    expect(calls[0].body.messages.map((message: any) => message.content).join('\n')).toContain('Rin has dry humor')
})
