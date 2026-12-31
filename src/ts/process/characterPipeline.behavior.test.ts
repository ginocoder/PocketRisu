import { get } from 'svelte/store'
import { visionProgress } from './visionProgress'
import { requestDiagnostics } from './requestDiagnostics'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
let visionVersion = 0
const versionResponse = (url: unknown) => url === '/api/image-observations/cache-version' ? new Response(JSON.stringify({version: String(visionVersion)})) : null
const recorded = vi.hoisted(() => ({ requests: [] as any[], image: null as any, images: {} as Record<string, any>, handler: null as null | (() => any) }))
vi.mock('./request/request', () => ({ requestChatData: async (arg: any, mode = 'model') => {
    recorded.requests.push({ formated: structuredClone(arg.formated), mode, useStreaming: arg.useStreaming, currentCharId: arg.currentChar?.chaId })
    if (recorded.handler) return await recorded.handler()
    return { type: 'success', result: 'REPLY: yeah, how did the exam go?', model: 'deepseek-ai/DeepSeek-V3.2' }
} }))
vi.mock('./files/inlays', async importOriginal => ({ ...await importOriginal<any>(), getInlayAsset: async (id: string) => recorded.images[id] ?? recorded.image }))
vi.mock('./modules', async importOriginal => ({ ...await importOriginal<any>(), moduleUpdate: () => {} }))
vi.mock('../tokenizer', async importOriginal => {
    const actual = await importOriginal<any>()
    return { ...actual,
        ChatTokenizer: class { async tokenizeChat(chat: any) { return Math.ceil(chat.content.length / 4) + 3 } },
        tokenize: async (text: string) => Math.ceil(text.length / 4),
        tokenizeNum: async (text: string) => Array.from(text).map((_, i) => i),
    }
})

import { setDatabase, getDatabase } from '../storage/database.svelte'
import { createBlankChar } from '../characters'
import { forageStorage } from '../globalApi.svelte'
import { selectedCharID } from '../stores.svelte'
import { generationStates, endGeneration } from './generationState'
import { createHypaV3Preset } from './memory/hypav3Preset'
import { sendChat, previewFormated } from './index.svelte'

beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Network disabled in synthetic pipeline tests'))
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-18T18:00:00Z'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    visionVersion++
    generationStates.set(new Map()); recorded.requests = []; recorded.image = null; recorded.images = {}; recorded.handler = null; requestDiagnostics.set(new Map())
    setDatabase({ characters: [], aiModel: 'xcustom:::synthetic-deepseek', maxContext: 16000, maxResponse: 1024,
        mainPrompt: 'Preserve {{char}} and their informal texting style.', jailbreak: '', additionalPrompt: '', globalNote: '', descriptionPrefix: '',
        username: 'Alex', notification: false, ttsAutoSpeech: false, requestLogEnabled: false,
        customModels: [{ id: 'xcustom:::synthetic-deepseek', name: 'DeepSeek fixture', internalId: 'deepseek-ai/DeepSeek-V3.2', format: 0, tokenizer: 13, flags: [] }],
    } as any)
    const char = createBlankChar()
    char.chaId = 'character'; char.name = 'Rin'; char.desc = 'Rin has dry humor and builds Minecraft houses.'
    char.systemPrompt = '{{original}}'; char.exampleMessage = '<START>\n{{user}}: hey\n{{char}}: hey nerd'
    char.customscript = [{ type: 'editoutput', in: '^REPLY: ', out: '', ableFlag: true, flag: 'g' }] as any
    char.chats[0] = { ...char.chats[0], id: 'chat', name: 'Synthetic chat', note: 'Keep short DMs.', message: [
        { role: 'user', data: 'My exam is tomorrow.', time: Date.now() - 86400_000, chatId: 'm0' },
        { role: 'char', data: 'at nine, right?', time: Date.now() - 86399_000, chatId: 'm1', saying: 'character' },
        { role: 'user', data: 'yeah', time: Date.now() - 86398_000, chatId: 'm2' },
    ] }
    getDatabase().characters.push(char); selectedCharID.set(0)
})
afterEach(() => { expect(get(visionProgress).size).toBe(0); vi.useRealTimers(); vi.restoreAllMocks(); generationStates.set(new Map()) })

describe('normal character pipeline baseline with synthetic data', () => {
    it('reports live waiting, stream progress and completion without changing the reply', async () => {
        let release: (value: any) => void
        recorded.handler = () => new Promise(resolve => { release = resolve })
        const pending = sendChat()
        await vi.waitFor(() => expect(get(requestDiagnostics).get('chat')?.stages.at(-1)?.stage).toBe('request'))
        expect(get(requestDiagnostics).get('chat')?.outcome).toBeUndefined()
        release!({ type: 'streaming', result: new ReadableStream({ start(controller) {
            controller.enqueue({ '0': 'REPLY: hey' }); controller.enqueue({ '0': 'REPLY: hey nerd' }); controller.close()
        } }) })
        expect(await pending).toBe(true)
        const trace = get(requestDiagnostics).get('chat')!
        expect(trace).toMatchObject({ outcome: 'completed', chunks: 2, characters: 15, budget: { maxContext: 16000 } })
        expect(trace.stages.map(stage => stage.stage)).toEqual(['preparing', 'lore', 'history', 'assembling', 'request', 'streaming', 'output', 'extras'])
        expect(getDatabase().characters[0].chats[0].message.at(-1)?.data).toBe('hey nerd')
        expect(JSON.stringify(trace)).not.toContain('hey nerd')
        expect(JSON.stringify(trace)).not.toContain('My exam')
    })
    it('closes diagnostics on provider exceptions and an explicitly stopped send', async () => {
        recorded.handler = () => { throw Error('SECRET provider body') }
        await expect(sendChat()).rejects.toThrow('SECRET')
        expect(get(requestDiagnostics).get('chat')?.outcome).toBe('failed')
        expect(JSON.stringify(get(requestDiagnostics).get('chat'))).not.toContain('SECRET')
        generationStates.set(new Map())
        const controller = new AbortController()
        recorded.handler = () => { controller.abort(); return { type: 'fail', result: 'Stopped' } }
        expect(await sendChat(-1, { signal: controller.signal })).toBe(false)
        expect(get(requestDiagnostics).get('chat')?.outcome).toBe('stopped')
    })
    it('preserves card, examples, prompt order and output regex in an ordinary reply', async () => {
        expect(await sendChat()).toBe(true)
        expect(recorded.requests).toMatchSnapshot()
        const chat = getDatabase().characters[0].chats[0]
        expect(chat.message.at(-1)?.data).toBe('yeah, how did the exam go?')
        expect(chat.message.at(-1)?.time).toBe(Date.now())
        expect(chat.message.filter(m => m.role === 'user')).toHaveLength(2)
    })
    it('uses active Hypa V3 memory in the same request and keeps stored metadata', async () => {
        const db = getDatabase(); const char = db.characters[0]; const chat = char.chats[0]
        const preset = createHypaV3Preset('Synthetic', { recentMemoryRatio: 1, similarMemoryRatio: 0 })
        db.memoryPresetId = 'memory'; db.memoryPresets = [{ id: 'memory', name: 'Synthetic', canon: { source: 'hypaV3', settings: preset.settings, budget: 1 }, blocks: [] }]
        chat.memoryPresetId = 'memory'; chat.supaMemory = true
        chat.hypaV3Data = { summaries: [{ text: 'Alex has an exam at nine.', chatMemos: ['m0'], isImportant: true, tags: ['exam'] }] }
        expect(await sendChat()).toBe(true)
        expect(recorded.requests).toMatchSnapshot()
        expect(chat.hypaV3Data.summaries[0].tags).toEqual(['exam'])
        expect(get(requestDiagnostics).get('chat')?.stages.some(stage => stage.stage === 'memory')).toBe(true)
    })
    it('feeds factual vision observations into the ordinary DeepSeek reply pipeline', async () => {
        const db = getDatabase(); const chat = db.characters[0].chats[0]
        recorded.image = { type: 'image', ext: 'png', name: 'fixture', width: 1, height: 1,
            data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jucsAAAAASUVORK5CYII=' }
        chat.message.at(-1).data = 'look at this {{inlay::fixture-image}}'
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected network request')
            expect(JSON.parse(String(init.body)).data).toBe(recorded.image.data)
            return new Response(JSON.stringify({ observation: 'A spruce house with a creeper near the entrance.', cached: false }), { headers: { 'content-type': 'application/json' } })
        })
        expect(await sendChat()).toBe(true)
        const request = recorded.requests.find(request => request.mode === 'model')
        expect(request.formated.some(message => message.content.includes('[Image observation]\nA spruce house with a creeper near the entrance.\n[/Image observation]'))).toBe(true)
        expect(request.formated.flatMap(message => message.multimodals || [])).toEqual([])
        expect(db.aiModel).toBe('xcustom:::synthetic-deepseek')
        expect(getDatabase().characters[0].chats[0].message.at(-1).data).toBe('yeah, how did the exam go?')
    })

    it('surfaces configured vision failures instead of silently substituting a caption', async () => {
        const chat = getDatabase().characters[0].chats[0]
        recorded.image = { type: 'image', data: 'data:image/png;base64,fixture', width: 1, height: 1 }
        chat.message.at(-1).data = 'look {{inlay::fixture-image}}'
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async url => versionResponse(url) ?? new Response(JSON.stringify({ code: 'VISION_PROVIDER_HTTP_401' }), { status: 502 }))
        await expect(sendChat()).rejects.toMatchObject({ name: 'VISION_OBSERVER_FAILED', message: expect.stringContaining('VISION_PROVIDER_HTTP_401') })
        expect(recorded.requests).toHaveLength(0)
        expect(get(requestDiagnostics).get('chat')).toMatchObject({outcome: 'failed', stages: expect.arrayContaining([{stage: 'vision', tick: expect.any(Number), endedTick: expect.any(Number)}])})
    })

    it('stops when auxiliary vision is disabled instead of using the local captioner', async () => {
        const chat = getDatabase().characters[0].chats[0]
        recorded.image = { type: 'image', data: 'data:image/png;base64,fixture', width: 1, height: 1 }
        chat.message.at(-1).data = 'look {{inlay::fixture-image}}'
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async url => versionResponse(url) ?? new Response(JSON.stringify({ code: 'VISION_DISABLED' }), { status: 503 }))
        await expect(sendChat()).rejects.toMatchObject({ name: 'VISION_OBSERVER_FAILED' })
        expect(recorded.requests).toHaveLength(0)
    })

    it('identifies an invalid historical image during a text-only follow-up', async () => {
        const chat = getDatabase().characters[0].chats[0]
        chat.message[0].data += ' {{inlayed::older-image}}'
        recorded.image = { type: 'image', data: 'data:image/gif;base64,fixture', width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async url => versionResponse(url) ?? new Response(JSON.stringify({ code: 'INVALID_IMAGE', imageReason: 'unsupported-format-or-data-uri' }), { status: 400 }))
        await expect(sendChat()).rejects.toMatchObject({ message: expect.stringContaining('earlier message') })
        expect(recorded.requests).toHaveLength(0)
    })

    it('recognizes historical inlayed markers without rewriting stored chat text', async () => {
        const chat = getDatabase().characters[0].chats[0]
        chat.message[0].data += ' {{inlayed::synthetic-old-image}}'
        const original = chat.message[0].data
        recorded.image = { type: 'image', data: 'data:image/png;base64,fixture', width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async url => versionResponse(url) ?? new Response(JSON.stringify({ observation: 'A synthetic spruce house.', cached: true }), { status: 200 }))
        expect(await sendChat()).toBe(true)
        expect(JSON.stringify(recorded.requests)).toContain('[Image observation]')
        expect(JSON.stringify(recorded.requests)).toContain('A synthetic spruce house.')
        expect(chat.message[0].data).toBe(original)
        expect(chat.message[0].data).not.toContain('[Image observation]')
        generationStates.set(new Map())
        vi.mocked(fetch).mockClear()
        expect(await sendChat()).toBe(true)
        expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/image-observations')).toHaveLength(0)
        expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/image-observations/cache-version')).toHaveLength(1)
        expect(JSON.stringify(recorded.requests.at(-1))).toContain('A synthetic spruce house.')
        expect(get(requestDiagnostics).get('chat')?.imagesReused).toBe(1)
        expect(get(requestDiagnostics).get('chat')?.stages.some(row => row.stage === 'vision')).toBe(false)
    })

    it('skips server lookups for cached image descriptions outside the active context window', async () => {
        const db = getDatabase(), chat = db.characters[0].chats[0]
        db.maxContext = 500
        db.maxResponse = 32
        const oldIds = ['old-image-one', 'old-image-two']
        chat.message = [
            { role: 'user', data: 'Ancient photo dump ' + 'padding '.repeat(800) + oldIds.map(id => ' {{inlayed::' + id + '}}').join(''), time: Date.now() - 86400_000, chatId: 'old-user' },
            { role: 'char', data: 'noted the old photos ' + 'padding '.repeat(400), time: Date.now() - 86399_000, chatId: 'old-char', saying: 'character' },
            { role: 'user', data: 'look at this {{inlay::recent-image}}', time: Date.now() - 1000, chatId: 'recent-user' },
        ]
        for (const id of [...oldIds, 'recent-image']) recorded.images[id] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-' + id), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        const lookedUp: string[] = []
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            const image = JSON.parse(String(init.body)).data
            const id = [...oldIds, 'recent-image'].find(id => recorded.images[id].data === image)
            expect(id).toBeDefined()
            lookedUp.push(id!)
            return new Response(JSON.stringify({ observation: 'Observation for ' + id, cached: true }))
        })
        expect(await sendChat()).toBe(true)
        expect(lookedUp).toEqual(['recent-image'])
        expect(JSON.stringify(recorded.requests.at(-1))).toContain('Observation for recent-image')
        expect(JSON.stringify(recorded.requests.at(-1))).not.toContain('Observation for old-image')
        expect(JSON.stringify(recorded.requests.at(-1))).not.toContain('Ancient photo dump')
        generationStates.set(new Map()); vi.mocked(fetch).mockClear(); lookedUp.length = 0
        chat.message.push({ role: 'user', data: 'A text-only follow-up.', time: Date.now(), chatId: 'follow-up' })
        expect(await sendChat()).toBe(true)
        expect(lookedUp).toEqual([])
        expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/image-observations')).toHaveLength(0)
        expect(JSON.stringify(recorded.requests.at(-1))).toContain('Observation for recent-image')
        expect(get(requestDiagnostics).get('chat')?.imagesReused).toBe(1)
        expect(get(requestDiagnostics).get('chat')?.imagesRequested ?? 0).toBe(0)
    })

    it('still resolves an in-window image-only message after deferring description lookups', async () => {
        const chat = getDatabase().characters[0].chats[0]
        chat.message.at(-1).data = '{{inlay::image-only}}'
        recorded.image = { type: 'image', data: 'data:image/png;base64,fixture-image-only', width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async url => versionResponse(url) ?? new Response(JSON.stringify({ observation: 'A lone synthetic lantern.', cached: true })))
        expect(await sendChat()).toBe(true)
        expect(JSON.stringify(recorded.requests.at(-1))).toContain('A lone synthetic lantern.')
    })

    it('skips out-of-window image lookups in adaptive context and still resolves the current image', async () => {
        const db = getDatabase(), chat = db.characters[0].chats[0]
        db.adaptiveContext = true
        db.inspectContext = true
        chat.message = [
            ...Array.from({length: 36}, (_, i) => ({
                role: (i % 2 ? 'char' : 'user') as 'char' | 'user',
                chatId: 'old-' + i,
                data: i === 0 ? 'Old scene {{inlayed::adaptive-old-image}}' : 'Earlier turn ' + i,
                time: Date.now() - 86400_000 + i * 1000,
                saying: i % 2 ? 'character' : undefined,
            })),
            { role: 'user', data: 'look {{inlay::adaptive-recent-image}}', time: Date.now(), chatId: 'adaptive-recent' },
        ]
        recorded.images['adaptive-old-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-adaptive-old'), width: 1, height: 1 }
        recorded.images['adaptive-recent-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-adaptive-recent'), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        const lookedUp: string[] = []
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            const image = JSON.parse(String(init.body)).data
            const id = ['adaptive-old-image', 'adaptive-recent-image'].find(id => recorded.images[id].data === image)
            expect(id).toBeDefined()
            lookedUp.push(id!)
            return new Response(JSON.stringify({ observation: 'Observation for ' + id, cached: true }))
        })
        expect(await sendChat()).toBe(true)
        expect(lookedUp).toEqual(['adaptive-recent-image'])
        expect(JSON.stringify(recorded.requests.at(-1))).toContain('Observation for adaptive-recent-image')
        expect(JSON.stringify(recorded.requests.at(-1))).not.toContain('Observation for adaptive-old-image')
        expect(get(requestDiagnostics).get('chat')?.context.range[0]).toBeGreaterThan(1)
    })

    it('resolves three historical images once and reuses all three on consecutive text-only turns', async () => {
        const chat = getDatabase().characters[0].chats[0]
        const ids = ['image-one', 'image-two', 'image-three']
        chat.message[0].data += ids.map(id => ' {{inlayed::' + id + '}}').join('')
        const original = chat.message[0].data
        for (const id of ids) recorded.images[id] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-' + id), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            const image = JSON.parse(String(init.body)).data
            const id = ids.find(id => recorded.images[id].data === image)
            expect(id).toBeDefined()
            return new Response(JSON.stringify({ observation: 'Observation for ' + id, cached: true }))
        })
        expect(await sendChat()).toBe(true)
        const cold = get(requestDiagnostics).get('chat')!
        expect(cold.imagesRequested).toBe(3)
        expect(cold.stages.filter(row => row.stage === 'vision')).toHaveLength(3)
        generationStates.set(new Map()); vi.mocked(fetch).mockClear()
        chat.message.push({ role: 'user', data: 'A text-only follow-up.', time: Date.now(), chatId: 'follow-up' })
        expect(await sendChat()).toBe(true)
        const warm = get(requestDiagnostics).get('chat')!
        expect(warm.imagesReused).toBe(3)
        expect(warm.imagesRequested ?? 0).toBe(0)
        expect(warm.stages.filter(row => row.stage === 'vision')).toHaveLength(0)
        expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/image-observations/cache-version')).toHaveLength(1)
        expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/image-observations')).toHaveLength(0)
        for (const id of ids) expect(JSON.stringify(recorded.requests.at(-1))).toContain('Observation for ' + id)
        expect(chat.message[0].data).toBe(original)
    })

    const enableHypaMemory = (experimental = false) => {
        const db = getDatabase(); const char = db.characters[0]; const chat = char.chats[0]
        const preset = createHypaV3Preset('Synthetic', { recentMemoryRatio: 1, similarMemoryRatio: 0, useExperimentalImpl: experimental, maxChatsPerSummary: 4, queryChatCount: 2 })
        db.memoryPresetId = 'memory'; db.memoryPresets = [{ id: 'memory', name: 'Synthetic', canon: { source: 'hypaV3', settings: preset.settings, budget: 1 }, blocks: [] }]
        chat.memoryPresetId = 'memory'; chat.supaMemory = true
        return { db, chat }
    }

    it.each([false, true])('includes cached image descriptions when Hypa V3 summarizes older messages (experimental %s)', async experimental => {
        const { db, chat } = enableHypaMemory(experimental)
        db.maxContext = 560
        db.maxResponse = 32
        chat.message = [
            { role: 'user', data: 'Look at the old greenhouse {{inlayed::summarized-image}} {{inlayed::summarized-image}}', time: Date.now() - 86400_000, chatId: 'old-image' },
            { role: 'char', data: 'That greenhouse photo is useful. ' + 'padding '.repeat(120), time: Date.now() - 86399_000, chatId: 'old-char', saying: 'character' },
            { role: 'user', data: 'Older filler ' + 'padding '.repeat(120), time: Date.now() - 86398_000, chatId: 'old-fill-user' },
            { role: 'char', data: 'Noted the filler. ' + 'padding '.repeat(120), time: Date.now() - 86397_000, chatId: 'old-fill-char', saying: 'character' },
            { role: 'user', data: 'What should we do next?', time: Date.now() - 1000, chatId: 'recent-user' },
        ]
        recorded.images['summarized-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-summarized-image'), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        const lookedUp: string[] = []
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            lookedUp.push('summarized-image')
            expect(JSON.parse(String(init.body)).data).toBe(recorded.images['summarized-image'].data)
            return new Response(JSON.stringify({ observation: 'A glass greenhouse with tomato vines.', cached: true }))
        })
        recorded.handler = async () => ({ type: 'success', result: 'Summary mentions a glass greenhouse with tomato vines.', model: 'deepseek-ai/DeepSeek-V3.2' })
        expect(await sendChat()).toBe(true)
        const memoryRequests = recorded.requests.filter(request => request.mode === 'memory')
        expect(memoryRequests.length).toBeGreaterThan(0)
        expect(JSON.stringify(memoryRequests)).toContain('A glass greenhouse with tomato vines.')
        expect(getDatabase().characters[0].chats[0].hypaV3Data.summaries.some((summary: any) => summary.chatMemos.includes('old-image'))).toBe(true)
        expect(lookedUp).toEqual(['summarized-image'])
    })

    it('does not look up already summarized older images that are outside the active window', async () => {
        const { db, chat } = enableHypaMemory()
        db.maxContext = 500
        db.maxResponse = 32
        chat.hypaV3Data = { summaries: [{ text: 'Alex photographed an old greenhouse.', chatMemos: ['old-image', 'old-char'], isImportant: true }] }
        chat.message = [
            { role: 'user', data: 'Ancient greenhouse {{inlayed::archived-image}} ' + 'padding '.repeat(80), time: Date.now() - 86400_000, chatId: 'old-image' },
            { role: 'char', data: 'archived reply ' + 'padding '.repeat(40), time: Date.now() - 86399_000, chatId: 'old-char', saying: 'character' },
            { role: 'user', data: 'look at this {{inlay::recent-image}}', time: Date.now() - 1000, chatId: 'recent-user' },
        ]
        recorded.images['archived-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-archived-image'), width: 1, height: 1 }
        recorded.images['recent-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-recent-image'), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        const lookedUp: string[] = []
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            const image = JSON.parse(String(init.body)).data
            const id = ['archived-image', 'recent-image'].find(id => recorded.images[id].data === image)
            expect(id).toBeDefined()
            lookedUp.push(id!)
            return new Response(JSON.stringify({ observation: 'Observation for ' + id, cached: true }))
        })
        expect(await sendChat()).toBe(true)
        expect(lookedUp).toEqual(['recent-image'])
        expect(JSON.stringify(recorded.requests.filter(request => request.mode === 'model').at(-1))).toContain('Observation for recent-image')
        expect(JSON.stringify(recorded.requests)).not.toContain('Observation for archived-image')
    })

    it('summarizes an image-only older message instead of skipping it as empty', async () => {
        const { db, chat } = enableHypaMemory()
        db.maxContext = 560
        db.maxResponse = 32
        chat.message = [
            { role: 'user', data: '{{inlayed::image-only-old}}', time: Date.now() - 86400_000, chatId: 'image-only-old' },
            { role: 'char', data: 'I can see that photo. ' + 'padding '.repeat(120), time: Date.now() - 86399_000, chatId: 'old-char', saying: 'character' },
            { role: 'user', data: 'Older filler ' + 'padding '.repeat(120), time: Date.now() - 86398_000, chatId: 'old-fill-user' },
            { role: 'char', data: 'Noted the filler. ' + 'padding '.repeat(120), time: Date.now() - 86397_000, chatId: 'old-fill-char', saying: 'character' },
            { role: 'user', data: 'Continue from that picture.', time: Date.now() - 1000, chatId: 'recent-user' },
        ]
        recorded.images['image-only-old'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-image-only-old'), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async url => versionResponse(url) ?? new Response(JSON.stringify({ observation: 'A lone brass lantern on a pier.', cached: true })))
        recorded.handler = async () => ({ type: 'success', result: 'Summary mentions a lone brass lantern on a pier.', model: 'deepseek-ai/DeepSeek-V3.2' })
        expect(await sendChat()).toBe(true)
        expect(JSON.stringify(recorded.requests.filter(request => request.mode === 'memory'))).toContain('A lone brass lantern on a pier.')
        expect(getDatabase().characters[0].chats[0].hypaV3Data.summaries.some((summary: any) => summary.chatMemos.includes('image-only-old'))).toBe(true)
    })

    it('reuses one lookup when the same image is summarized and later kept in context', async () => {
        const { db, chat } = enableHypaMemory()
        db.adaptiveContext = true
        db.maxContext = 900
        db.maxResponse = 32
        chat.message = [
            ...Array.from({ length: 8 }, (_, i) => ({
                role: (i % 2 ? 'char' : 'user') as 'char' | 'user',
                chatId: 'pad-' + i,
                data: (i === 0 ? 'Shared scene {{inlayed::shared-image}} ' : 'Padded turn ' + i + ' ') + 'padding '.repeat(40),
                time: Date.now() - 86400_000 + i * 1000,
                saying: i % 2 ? 'character' : undefined,
            })),
            { role: 'user', data: 'Remember the shared scene?', time: Date.now(), chatId: 'recent-user' },
        ]
        recorded.images['shared-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-shared-image'), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        let lookups = 0
        vi.mocked(fetch).mockImplementation(async url => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            lookups++
            return new Response(JSON.stringify({ observation: 'Observation for shared-image', cached: true }))
        })
        recorded.handler = async () => ({ type: 'success', result: 'Summary of the shared scene.', model: 'deepseek-ai/DeepSeek-V3.2' })
        expect(await sendChat()).toBe(true)
        expect(lookups).toBe(1)
        expect(JSON.stringify(recorded.requests)).toContain('Observation for shared-image')
    })

    it('keeps adaptive out-of-window image lookups skipped unless Hypa is summarizing them', async () => {
        const db = getDatabase(), chat = db.characters[0].chats[0]
        db.adaptiveContext = true
        chat.message = [
            ...Array.from({length: 36}, (_, i) => ({
                role: (i % 2 ? 'char' : 'user') as 'char' | 'user',
                chatId: 'old-' + i,
                data: i === 0 ? 'Old scene {{inlayed::adaptive-skipped-image}}' : 'Earlier turn ' + i,
                time: Date.now() - 86400_000 + i * 1000,
                saying: i % 2 ? 'character' : undefined,
            })),
            { role: 'user', data: 'look {{inlay::adaptive-kept-image}}', time: Date.now(), chatId: 'adaptive-recent' },
        ]
        recorded.images['adaptive-skipped-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-adaptive-skipped'), width: 1, height: 1 }
        recorded.images['adaptive-kept-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-adaptive-kept'), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        const lookedUp: string[] = []
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            const image = JSON.parse(String(init.body)).data
            const id = ['adaptive-skipped-image', 'adaptive-kept-image'].find(id => recorded.images[id].data === image)
            expect(id).toBeDefined()
            lookedUp.push(id!)
            return new Response(JSON.stringify({ observation: 'Observation for ' + id, cached: true }))
        })
        expect(await sendChat()).toBe(true)
        expect(lookedUp).toEqual(['adaptive-kept-image'])
    })

    it('surfaces a failed lookup for an older image that Hypa needs to summarize', async () => {
        const { db, chat } = enableHypaMemory()
        db.maxContext = 560
        db.maxResponse = 32
        chat.message = [
            { role: 'user', data: 'Broken archive {{inlayed::broken-old-image}}', time: Date.now() - 86400_000, chatId: 'broken-old' },
            { role: 'char', data: 'Saved that archive photo. ' + 'padding '.repeat(120), time: Date.now() - 86399_000, chatId: 'old-char', saying: 'character' },
            { role: 'user', data: 'Older filler ' + 'padding '.repeat(120), time: Date.now() - 86398_000, chatId: 'old-fill-user' },
            { role: 'char', data: 'Noted the filler. ' + 'padding '.repeat(120), time: Date.now() - 86397_000, chatId: 'old-fill-char', saying: 'character' },
            { role: 'user', data: 'What happened after that?', time: Date.now() - 1000, chatId: 'recent-user' },
        ]
        recorded.images['broken-old-image'] = { type: 'image', data: 'data:image/gif;base64,fixture', width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async url => versionResponse(url) ?? new Response(JSON.stringify({ code: 'INVALID_IMAGE', imageReason: 'unsupported-format-or-data-uri' }), { status: 400 }))
        await expect(sendChat()).rejects.toMatchObject({ message: expect.stringContaining('earlier message') })
        expect(recorded.requests.filter(request => request.mode === 'model')).toHaveLength(0)
    })

    it('includes a deferred image description when adaptive context excerpts an older matching message', async () => {
        const db = getDatabase(), chat = db.characters[0].chats[0]
        db.adaptiveContext = true
        db.inspectContext = true
        chat.message = [
            { role: 'user', data: 'The juniper greenhouse key is under the third pot. {{inlayed::excerpt-image}}', time: Date.now() - 86400_000, chatId: 'excerpt-old' },
            ...Array.from({ length: 34 }, (_, i) => ({
                role: (i % 2 ? 'char' : 'user') as 'char' | 'user',
                chatId: 'later-' + i,
                data: 'Unrelated later turn ' + i,
                time: Date.now() - 3600_000 + i * 1000,
                saying: i % 2 ? 'character' : undefined,
            })),
            { role: 'user', data: 'Remember where we left the juniper greenhouse key earlier?', time: Date.now(), chatId: 'excerpt-now' },
        ]
        recorded.images['excerpt-image'] = { type: 'image', data: 'data:image/png;base64,' + btoa('synthetic-excerpt-image'), width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        const lookedUp: string[] = []
        vi.mocked(fetch).mockImplementation(async url => {
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request')
            lookedUp.push('excerpt-image')
            return new Response(JSON.stringify({ observation: 'A clay pot beside a greenhouse door.', cached: true }))
        })
        expect(await sendChat()).toBe(true)
        expect(get(requestDiagnostics).get('chat')?.context?.excerpt).toBeGreaterThanOrEqual(0)
        expect(lookedUp).toEqual(['excerpt-image'])
        expect(JSON.stringify(recorded.requests.at(-1))).toContain('A clay pot beside a greenhouse door.')
        expect(JSON.stringify(recorded.requests.at(-1))).toContain('Earlier user message:')
    })

    it('keeps a chat-scoped progress indicator active only while observing an image', async () => {
        const chat = getDatabase().characters[0].chats[0]
        chat.message.at(-1).data += ' {{inlay::synthetic-image}}'
        recorded.image = { type: 'image', data: 'data:image/png;base64,fixture', width: 1, height: 1 }
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        let finish: (response: Response) => void
        vi.mocked(fetch).mockImplementation(async url => {
            if (url === '/api/chat-activity') return new Response('{}');
            const version = versionResponse(url); if (version) return version
            if (url !== '/api/image-observations') throw Error('Unexpected request');
            return new Promise(resolve => { finish = resolve });
        })
        const running = sendChat()
        await vi.waitFor(() => expect(get(visionProgress).has(JSON.stringify(['character','chat']))).toBe(true))
        finish!(new Response(JSON.stringify({ observation: 'A synthetic house.' })))
        expect(await running).toBe(true)
        expect(get(visionProgress).size).toBe(0)
    })

})

describe('adaptive browser context', () => {
    it('respects custom ordering, active lore, persona, chat ranges, example roles and post instructions', async () => {
        const db = getDatabase()
        db.adaptiveContext = true
        db.inspectContext = true
        db.personaPrompt = 'A student.'
        db.promptTemplate = [
            {type:'plain',role:'system',type2:'main',text:'Main instruction.'},
            {type:'description'}, {type:'persona'}, {type:'lorebook'},
            {type:'chat',rangeStart:-2,rangeEnd:'end'}, {type:'postEverything'},
        ] as any
        db.promptSettings.postEndInnerFormat = 'End instruction.'
        db.characters[0].globalLore = ['exam','spacecraft'].map(key => ({ key, content:'Lore for '+key,
            comment:'fixture',mode:'normal',insertorder:10,alwaysActive:false,selective:false,secondkey:'' }))
        expect(await sendChat()).toBe(true)
        const payload = recorded.requests[0].formated
        const body = payload.map((m:any) => m.content).join('\n')
        expect(body).toContain('Main instruction.')
        expect(body).toContain('A student.')
        expect(body).toContain('Lore for exam')
        expect(body).not.toContain('Lore for spacecraft')
        expect(body).not.toContain('My exam is tomorrow.')
        expect(body).toContain('hey nerd\n[End of example dialogue]\nat nine, right?')
        expect(payload.at(-1).content).toBe('End instruction.')
        expect(payload.at(-2).content).toBe('yeah')
        const info = get(requestDiagnostics).get('chat').context
        expect(info.range).toEqual([2,3])
        expect(info.components.identity).toBeGreaterThan(0)
        expect(info.components.lore).toBeGreaterThan(0)
        expect(JSON.stringify(info)).not.toMatch(/Rin|student|Lore for exam|nerd|Alex/)
    })
    it('regenerates from the same user turn after removing the previous swipe and can switch back', async () => {
        const db = getDatabase(), chat = db.characters[0].chats[0]
        db.adaptiveContext = true
        expect(await sendChat()).toBe(true)
        expect(get(requestDiagnostics).get('chat').context).toBeUndefined()
        endGeneration(chat.id)
        getDatabase().characters[0].chats[0].message.pop()
        expect(await sendChat()).toBe(true)
        expect(recorded.requests[1]).toEqual(recorded.requests[0])
        endGeneration(chat.id)
        getDatabase().characters[0].chats[0].message.pop()
        db.adaptiveContext = false
        db.inspectContext = true
        expect(await sendChat()).toBe(true)
        expect(get(requestDiagnostics).get('chat').context.mode).toBe('legacy')
        expect(recorded.requests[2].formated.some((m:any) => m.content === 'yeah')).toBe(true)
    })
})

it.each([false,true])('keeps authored memory wrappers with and without matching evidence (match %s)', async match => {
    const db = getDatabase(), chat = db.characters[0].chats[0]
    db.adaptiveContext = db.inspectContext = true
    db.promptTemplate = [{type:'description'}, {type:'memory',role2:'user',innerFormat:'Reference section: {{slot}}'},
        {type:'chat',rangeStart:0,rangeEnd:'end'}] as any
    const preset = createHypaV3Preset('Synthetic', { recentMemoryRatio:1,similarMemoryRatio:0 })
    db.memoryPresetId = chat.memoryPresetId = 'mem'
    db.memoryPresets = [{id:'mem',name:'Synthetic',canon:{source:'hypaV3',settings:preset.settings,budget:1},blocks:[]}]
    chat.message = Array.from({length:41},(_,i) => ({role:i%2?'char':'user',chatId:'t'+i,
        data:i===40 ? 'Which train station?' : 'A rainy day.'}))
    chat.hypaV3Data = {summaries:[{text:match?'Juniper station':'Oak tree',chatMemos:['t0'],isImportant:false}]}
    expect(await sendChat()).toBe(true)
    const wrapper = recorded.requests[0].formated.find((m:any) => m.content.startsWith('Reference section:'))
    expect(wrapper.role).toBe('user')
    expect(wrapper.content.includes('Juniper station')).toBe(match)
    expect(wrapper.content).not.toContain('Oak tree')
    expect(get(requestDiagnostics).get('chat').context.included).toBe(match?1:0)
})

it('keeps disabled and reset history out of both active context and conditional lore', async () => {
    const db = getDatabase(), char = db.characters[0], chat = char.chats[0]
    db.adaptiveContext = true
    chat.message = [
        {role:'user',chatId:'hidden1',data:'opal box behind stairs'},
        {role:'char',chatId:'reset',data:'start again',disabled:'allBefore'},
        {role:'user',chatId:'hidden2',data:'opal box upstairs',disabled:true},
        {role:'user',chatId:'latest',data:'Remember the opal box?'},
    ]
    char.globalLore = [{key:'stairs',comment:'test',content:'Hidden clue',insertorder:20,secondkey:'',
        alwaysActive:false,mode:'normal',selective:false}]
    expect(await sendChat()).toBe(true)
    const prompt = JSON.stringify(recorded.requests[0].formated)
    expect(prompt).toContain('Remember the opal box?')
    expect(prompt).not.toMatch(/stairs|start again|Hidden clue/)
})
