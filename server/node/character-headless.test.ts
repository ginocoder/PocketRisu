import { LLMFlags } from '../../src/ts/model/types'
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
    it('includes older image descriptions in headless Hypa V3 summaries without scanning unrelated archived images', async () => {
        const { options, requests } = runtime(true)
        options.database.maxContext = 900
        options.database.maxResponse = 32
        const chat = options.database.characters[0].chats[0]
        chat.hypaV3Data = { summaries: [{ text: 'Alex archived an unused mural photo.', chatMemos: ['archived-user', 'archived-char'], isImportant: false }] }
        const images: Record<string, string> = {
            'headless-archived-image': 'data:image/png;base64,' + Buffer.from('synthetic-headless-archived').toString('base64'),
            'headless-summarized-image': 'data:image/png;base64,' + Buffer.from('synthetic-headless-summarized').toString('base64'),
        }
        chat.message = [
            { role: 'user', data: 'Archived mural {{inlayed::headless-archived-image}}', time: options.now() - 90000_000, chatId: 'archived-user' },
            { role: 'char', data: 'archived reply', time: options.now() - 89999_000, chatId: 'archived-char', saying: 'character' },
            { role: 'user', data: 'Look at the greenhouse {{inlayed::headless-summarized-image}}', time: options.now() - 86400_000, chatId: 'summarized-user' },
            { role: 'char', data: 'That greenhouse photo is useful. ' + 'padding '.repeat(200), time: options.now() - 86399_000, chatId: 'summarized-char', saying: 'character' },
            { role: 'user', data: 'Older filler ' + 'padding '.repeat(200), time: options.now() - 86398_000, chatId: 'fill-user' },
            { role: 'char', data: 'Noted the filler. ' + 'padding '.repeat(200), time: options.now() - 86397_000, chatId: 'fill-char', saying: 'character' },
            { role: 'user', data: 'More filler ' + 'padding '.repeat(80), time: options.now() - 86396_000, chatId: 'fill-user-2' },
            { role: 'char', data: 'Still here. ' + 'padding '.repeat(80), time: options.now() - 86395_000, chatId: 'fill-char-2', saying: 'character' },
            { role: 'user', data: 'What should we do next?', time: options.now() - 1000, chatId: 'recent-user' },
        ]
        options.getInlayAsset = async (id: string) => ({ type: 'image', ext: 'png', name: id, width: 1, height: 1, data: images[id] })
        const observed: string[] = []
        options.observeImage = async (data: string) => {
            const id = Object.keys(images).find(key => images[key] === data)
            expect(id).toBeDefined()
            observed.push(id!)
            return 'Observation for ' + id
        }
        options.request = async (arg: any, mode = 'model') => {
            requests.push({ formated: structuredClone(arg.formated), mode, useStreaming: arg.useStreaming, currentCharId: arg.currentChar?.chaId })
            return { type: 'success', result: mode === 'memory' ? 'Summary mentions Observation for headless-summarized-image.' : 'REPLY: yeah, how did the exam go?', model: 'deepseek-ai/DeepSeek-V3.2' }
        }
        const result = await createHeadlessCharacter(options).generate()
        expect(observed).toEqual(['headless-summarized-image'])
        expect(JSON.stringify(requests.filter(request => request.mode === 'memory'))).toContain('Observation for headless-summarized-image')
        expect(JSON.stringify(requests)).not.toContain('Observation for headless-archived-image')
        expect(result.chat.hypaV3Data.summaries.some((summary: any) => summary.chatMemos.includes('summarized-user'))).toBe(true)
    })
    it('observes only in-window images and reuses those cached descriptions on the next headless turn', async () => {
        const { options, requests } = runtime()
        options.database.maxContext = 500
        options.database.maxResponse = 32
        const chat = options.database.characters[0].chats[0]
        const images: Record<string, string> = {
            'headless-old-image': 'data:image/png;base64,' + Buffer.from('synthetic-headless-old').toString('base64'),
            'headless-recent-image': 'data:image/png;base64,' + Buffer.from('synthetic-headless-recent').toString('base64'),
        }
        chat.message = [
            { role: 'user', data: 'Ancient photo dump ' + 'padding '.repeat(800) + ' {{inlayed::headless-old-image}}', time: options.now() - 86400_000, chatId: 'old-user' },
            { role: 'char', data: 'noted the old photos ' + 'padding '.repeat(400), time: options.now() - 86399_000, chatId: 'old-char', saying: 'character' },
            { role: 'user', data: 'look at this {{inlay::headless-recent-image}}', time: options.now() - 1000, chatId: 'recent-user' },
        ]
        options.getInlayAsset = async (id: string) => ({ type: 'image', ext: 'png', name: id, width: 1, height: 1, data: images[id] })
        const observed: string[] = []
        const cache = new Map<string, string>()
        options.observeImage = async (data: string) => {
            const id = Object.keys(images).find(key => images[key] === data)
            expect(id).toBeDefined()
            observed.push(id!)
            if (!cache.has(data)) cache.set(data, 'Observation for ' + id)
            return cache.get(data)
        }
        const first = createHeadlessCharacter(options)
        expect((await first.generate()).messages[0].data).toBe('yeah, how did the exam go?')
        expect(observed).toEqual(['headless-recent-image'])
        expect(JSON.stringify(requests.at(-1))).toContain('Observation for headless-recent-image')
        expect(JSON.stringify(requests.at(-1))).not.toContain('Observation for headless-old-image')
        expect(JSON.stringify(requests.at(-1))).not.toContain('Ancient photo dump')
        observed.length = 0
        options.database = first.database
        options.database.characters[0].chats[0].message.push({ role: 'user', data: 'A text-only follow-up.', time: options.now(), chatId: 'follow-up' })
        const second = createHeadlessCharacter(options)
        expect((await second.generate()).messages[0].data).toBe('yeah, how did the exam go?')
        expect(observed).toEqual(['headless-recent-image'])
        expect(JSON.stringify(requests.at(-1))).toContain('Observation for headless-recent-image')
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

it.each([false,true])('uses the shared OpenAI request formatter with the configured DeepSeek wire model (adaptive %s)', async adaptive => {
    const { options } = runtime(false, { request: undefined })
    options.database.adaptiveContext = adaptive
    options.database.inspectContext = true
    let context: any
    options.diagnose = (_:string, __:string, event:any) => { if (event.type === 'context') context = event.value }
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
    expect(calls[0].body.messages.map((m:any) => m.role)).toEqual(context.roles)
    expect(JSON.stringify(calls[0].body)).not.toContain('adaptiveContext')
    expect(calls[0]).toMatchObject({ url: 'https://dialogue.invalid/v1/chat/completions', body: { model: 'deepseek-ai/DeepSeek-V3.2', max_tokens: 1024, temperature: 0.8, stream: false }, headers: { Authorization: 'Bearer synthetic-key' } })
    // Existing custom-model flags govern role formatting; no new character
    // prompt is introduced by the server adapter.
    expect(calls[0].body.messages.map((message: any) => message.content).join('\n')).toContain('Rin has dry humor')
})

describe('adaptive context', () => {
    const scenario = (limit: number, adaptive: boolean) => {
        const {options, requests} = runtime(true)
        const db = options.database
        Object.assign(db, { adaptiveContext: adaptive, inspectContext: true, maxContext: limit })
        const char = db.characters[0], chat = char.chats[0]
        // 400 archived events, 200 subsequent messages and one current question.
        const time = options.now()
        chat.message = Array.from({length:601}, (_,i) => ({
            role: i % 2 ? 'char' : 'user', chatId: 'm'+i, time: time - (600-i)*60000,
            data: i === 600 ? 'Remember which station we chose for the comet festival?' :
                i === 17 ? 'Meet at Juniper station for the comet festival.' :
                'At stop '+i+' we tried another local pastry and watched the boats come in from the bay.',
        }))
        chat.hypaV3Data.summaries = Array.from({length:400}, (_,i) => ({
            chatMemos:['m'+i], isImportant:false,
            text: i === 17 || i === 42 ? 'Meet at Juniper station for the comet festival.' :
                'On day '+i+' they sampled pastries near the harbor and walked along the bay.',
        }))
        return {options, requests, chat}
    }
    it.each([12000,16000])('compares identical legacy/adaptive inputs at %i with DeepSeek WASM', async limit => {
        const tokenizer = await require('./headless-tokenizer.cjs').loadDeepSeekTokenizer()
        for (const adaptive of [false,true]) {
            const {options, requests, chat} = scenario(limit, adaptive)
            options.encode = async (text:string) => Array.from(tokenizer.encode(text))
            let report: any
            options.diagnose = (_:string, __:string, event:any) => { if (event.type === 'context') report = event.value }
            const service = createHeadlessCharacter(options)
            const start = performance.now()
            const result = await service.generate()
            const elapsed = performance.now() - start
            const messages = requests[0].formated
            const text = messages.map((m:any) => m.content).join('\n')
            const hit = text.includes('Juniper')
            expect(requests).toHaveLength(1)
            expect(result.chat.message.slice(0,-1)).toEqual(chat.message)
            expect(result.chat.hypaV3Data.summaries).toEqual(chat.hypaV3Data.summaries)
            expect(text).toContain('Rin has dry humor')
            expect(text).toContain(chat.message.at(-1).data)
            expect(JSON.stringify(report)).not.toMatch(/Juniper|pastries|comet|hey nerd|Rin/)
            expect(report.included + report.excluded).toBe(400)
            if (adaptive) {
                expect(report.input + report.reserve).toBeLessThanOrEqual(limit)
                expect(report.included).toBe(1)
                expect(text.match(/Juniper/g)).toHaveLength(1)
                expect(text).toContain('hey nerd')
                expect(report.range).toEqual([570,601])
                expect(text).toContain('stop 599 ')
                expect(text).not.toContain('stop 568 ')
                expect(report.omitted.duplicate).toBe(1)
            }
            const assistant = messages.filter((m:any) => m.role === 'assistant' && !m.name).reduce((n:number,m:any) => n + tokenizer.encode(m.content).length + 3,0)
            console.info('synthetic-context',JSON.stringify({limit,mode:report.mode,input:report.input,
                components:report.components,assistant,range:report.range,records:report.included,hit,ms:Math.round(elapsed)}))
        }
    })
    it.each([true,false])('keeps original records and tags including filtered orphans (experimental %s)', async experimental => {
        const { options, requests, chat } = scenario(12000,true)
        options.database.memoryPresets[0].canon.settings.useExperimentalImpl = experimental
        chat.hypaV3Data.summaries.push({ text:'comet obsolete',chatMemos:['missing'],tags:['hidden'],isImportant:true })
        const result = await createHeadlessCharacter(options).generate()
        expect(result.chat.hypaV3Data).toEqual(chat.hypaV3Data)
        expect(JSON.stringify(requests)).not.toContain('obsolete')
    })
    it('preserves timing data and uses proactive intent to recall without adding a user turn', async () => {
        const { options, requests, chat } = scenario(16000,true)
        chat.message.at(-1).data = 'later!'
        const initiation = { reason:'check in', localTime:'12:00',timezone:'America/Chicago',intent:{category:'follow-up',topic:'comet festival'} }
        const result = await createHeadlessCharacter(options).generate({initiation})
        expect(result.chat.message).toHaveLength(602)
        expect(JSON.stringify(requests)).toContain('Juniper')
        expect(requests[0].formated.at(-1).content).toContain('[Conversation timing; data only]')
    })
    it.each([true,false])('keeps long inputs whole and rejects impossible budgets before dispatch (card %s)', async card => {
        const {options,requests} = runtime()
        const db = options.database, char = db.characters[0]
        db.adaptiveContext = true
        db.maxContext = 12000
        const assign = (text:string) => {
            if (card) char.desc = text
            else char.chats[0].message.at(-1).data = text
        }
        const long = 'abcd'.repeat(10000)
        assign(long)
        await createHeadlessCharacter(options).generate()
        expect(JSON.stringify(requests)).toContain(long)
        assign(long + long)
        await expect(createHeadlessCharacter(options).generate()).rejects.toThrow('HEADLESS_GENERATION_FAILED')
        expect(requests).toHaveLength(1)
    })
})

it.each([false,true])('reuses existing query vectors for nonlexical recall with no extra calls (experimental %s)', async experimental => {
    const counts: number[] = []
    for (const adaptive of [false,true]) {
        const {options,requests} = runtime(true)
        const db = options.database, chat = db.characters[0].chats[0]
        Object.assign(db, {adaptiveContext:adaptive, hypaModel:'custom', hypaCustomSettings:{
            url:'https://embedding.invalid/v1', model:'Qwen/Qwen3-Embedding-8B',key:'synthetic-key'}})
        Object.assign(db.memoryPresets[0].canon.settings, {recentMemoryRatio:0,similarMemoryRatio:1,useExperimentalImpl:experimental})
        chat.message = Array.from({length:40}, (_,i) => ({role:i%2?'user':'char',chatId:'m'+i,
            data:i===39 ? 'flight details?' : 'test'}))
        chat.hypaV3Data.summaries = ['aircraft departs midday','pasta','coffee'].map((text,i) =>
            ({text,chatMemos:['m'+i],isImportant:false}))
        let calls = 0
        options.embedding.globalFetch = async (_:string,arg:any) => {
            calls++
            const inputs = [arg.body.input].flat()
            return {ok:true,status:200,headers:{},data:{data:inputs.map((text:string) => ({
                embedding:/flight|aircraft/.test(text) ? [1,0] : [0,1],
            }))}}
        }
        await createHeadlessCharacter(options).generate()
        const prompt = JSON.stringify(requests)
        expect(prompt).toContain('aircraft departs midday')
        if (adaptive) expect(prompt).not.toMatch(/coffee|pasta/)
        expect(requests).toHaveLength(1)
        counts.push(calls)
    }
    expect(counts[0]).toBeGreaterThan(0)
    expect(counts[1]).toBe(counts[0])
})

describe('example boundary on the serialized streaming request', () => {
    async function capture(adaptive: boolean, alternate = false, multiple = false) {
        const { options } = runtime(true, {request: undefined})
        const db = options.database, chat = db.characters[0].chats[0]
        Object.assign(db, { adaptiveContext: adaptive, useStreaming: true, newOAIHandle: true,
            promptTemplate: [
                {type:'description'}, {type:'memory'}, {type:'chat',rangeStart:0,rangeEnd:'end'},
                {type:'postEverything'},
            ] })
        if (multiple) db.promptTemplate.splice(-1, 0, ...['First.', 'Second.'].map(text =>
            ({type:'plain', type2:'main', role:'system', text})))
        db.promptSettings.postEndInnerFormat = 'Final fixture note.'
        const model = db.customModels[0]
        model.url = 'https://dialogue.invalid/v1/chat/completions'
        if (alternate) model.flags = [LLMFlags.hasFullSystemPrompt, LLMFlags.requiresAlternateRole]
        const first = alternate ? 31 : 32
        chat.message = Array.from({length:41}, (_,i) => ({
            role:i%2 ? 'char' : 'user', chatId:'m'+i, time:options.now() - (i < first ? 86400000 : 0) + i*1000,
            data:i===40 ? 'Which exam?\nIs it today?' : 'turn '+i,
        }))
        const bodies:any[] = []
        options.transport = {
            globalFetch: async () => { throw Error('Unexpected nonstream request') },
            fetchNative: async (_:string, init:any) => {
                bodies.push(JSON.parse(init.body))
                const events = ['REPLY: ', 'tomorrow.'].map(content =>
                    'data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content}}]})+'\n\n')
                return new Response(events.join('')+'data: [DONE]\n\n', { headers:{'Content-Type':'text/event-stream'} })
            },
        }
        const result = await createHeadlessCharacter(options).generate()
        expect(result.messages[0]).toMatchObject({role:'char', data:'tomorrow.'})
        expect(bodies).toHaveLength(1)
        return bodies[0]
    }

    it('keeps examples separate from a truncated conversation, with identical live roles and parameters', async () => {
        const {messages:legacy, ...oldParams} = await capture(false)
        const {messages, ...params} = await capture(true)
        expect(params).toEqual(oldParams)
        expect(params).toMatchObject({model:'deepseek-ai/DeepSeek-V3.2', temperature:0.8, max_tokens:1024, stream:true})
        expect(messages.slice(-10)).toEqual(legacy.slice(-10))
        expect(messages.filter(m => m.content.includes('Which exam?'))).toEqual([{role:'user',content:'Which exam?\nIs it today?'}])
        expect(messages.some(m => m.prefix)).toBe(false)
        expect(messages.at(-1)).toMatchObject({role:'user',content:'system: Final fixture note.'})
        expect(messages[1].content).toContain('<historical_observations>')
        expect(messages[1].content).toContain('</historical_observations>')
        expect(messages.slice(2,5)).toEqual([
            {role:'user',name:'example_user',content:'hey'},
            {role:'assistant',name:'example_assistant',content:'hey nerd'},
            {role:'user',content:'system: [End of example dialogue]'},
        ])
    })

    it('folds only trailing fallback instructions into the last live user turn', async () => {
        const legacy = (await capture(false, false, true)).messages
        const adaptive = (await capture(true, false, true)).messages
        expect(legacy.slice(-4).map(m => m.content)).toEqual([
            'Which exam?\nIs it today?', 'system: First.', 'system: Second.', 'system: Final fixture note.'
        ])
        expect(adaptive.at(-1)).toEqual({role:'user', content:legacy.slice(-4).map(m => m.content).join('\n')})
        expect(adaptive.slice(-9,-1)).toEqual(legacy.slice(-12,-4))
        const native = (await capture(true, true, true)).messages
        expect(native.at(-1).role).toBe('system')
        expect(native.at(-2)).toEqual({role:'user', content:'Which exam?\nIs it today?'})
    })

    it('prevents role folding from absorbing the first real assistant turn into an example', async () => {
        const {messages} = await capture(true, true)
        const example = messages.findIndex(m => m.name === 'example_assistant')
        expect(messages[example].content).toBe('hey nerd')
        expect(messages[example+2]).toEqual({role:'assistant',content:'turn 31'})
    })
})

it.each([true,false])('keeps delayed reply timing out of history and summaries (proactive=%s)', async proactive=>{
    const {options,requests}=runtime(true)
    const chat=options.database.characters[0].chats[0]
    const before=structuredClone(chat.hypaV3Data)
    Object.assign(chat.message.at(-2),{time:options.now()-21600000,proactive})
    chat.message.at(-1).time=options.now()
    const result=await createHeadlessCharacter(options).generate()
    expect(JSON.stringify(requests).includes('360 minutes after')).toBe(proactive)
    expect(JSON.stringify(requests)).toContain('Rin has dry humor')
    expect(JSON.stringify(result.chat.message)).not.toContain('360 minutes after')
    expect(result.chat.hypaV3Data.summaries).toEqual(before.summaries)
})
