import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const recorded = vi.hoisted(() => ({ requests: [] as any[], image: null as any }))
vi.mock('./request/request', () => ({ requestChatData: async (arg: any, mode = 'model') => {
    recorded.requests.push({ formated: structuredClone(arg.formated), mode, useStreaming: arg.useStreaming, currentCharId: arg.currentChar?.chaId })
    return { type: 'success', result: 'REPLY: yeah, how did the exam go?', model: 'deepseek-ai/DeepSeek-V3.2' }
} }))
vi.mock('./files/inlays', async importOriginal => ({ ...await importOriginal<any>(), getInlayAsset: async () => recorded.image }))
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
import { generationStates } from './generationState'
import { createHypaV3Preset } from './memory/hypav3Preset'
import { sendChat, previewFormated } from './index.svelte'

beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Network disabled in synthetic pipeline tests'))
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-18T18:00:00Z'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    generationStates.set(new Map()); recorded.requests = []; recorded.image = null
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
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); generationStates.set(new Map()) })

describe('normal character pipeline baseline with synthetic data', () => {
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
    })
    it('feeds factual vision observations into the ordinary DeepSeek reply pipeline', async () => {
        const db = getDatabase(); const chat = db.characters[0].chats[0]
        recorded.image = { type: 'image', ext: 'png', name: 'fixture', width: 1, height: 1,
            data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jucsAAAAASUVORK5CYII=' }
        chat.message.at(-1).data = 'look at this {{inlay::fixture-image}}'
        vi.spyOn(forageStorage, 'createAuth').mockResolvedValue('synthetic-auth')
        vi.mocked(fetch).mockImplementation(async (url, init) => {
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

})
