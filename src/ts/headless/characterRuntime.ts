import { createHeadlessRequests } from './requestRuntime'
import { writable } from 'svelte/store'
import { createCharacterPipeline } from '../process/characterPipelineCore'
import { createCbsParser } from '../parser/cbsParserCore'
import { createChatVariables } from '../parser/chatVarCore'
import { createArithmetic } from '../process/arithmeticCore'
import { createCharacterContext } from '../process/characterContext'
import * as text from '../process/characterTextUtils'
import { createModuleRuntime } from '../process/moduleCore'
import { createModelBindings } from '../process/request/modelPresetBindingCore'
import { resolveModelInfo } from '../model/modelInfoCore'
import { LLMFlags } from '../model/types'
import { createLorebookRuntime } from '../process/lorebookCore'
import { createCharacterScripts } from '../process/characterScriptsCore'
import { createExampleMessages } from '../process/exampleMessagesCore'
import { createChatMLParser } from '../parser/chatMLCore'
import { createChatNormalizer } from '../storage/chatNormalizeCore'
import { createModelLabel } from '../process/models/modelStringCore'
import { createAdditionalInformation } from '../process/embedding/addinfoCore'
import { createHypaEmbedding, similarity, contextHash } from '../process/memory/hypaEmbeddingCore'
import { createHypaEmbeddingV2 } from '../process/memory/hypaEmbeddingV2Core'
import { createHypaV3 } from '../process/memory/hypav3Core'
import { getActiveHypaV3Preset } from '../process/memory/memoryPresets'
import { resolveModelPresetContextBudget } from '../process/request/contextBudget'
import { createChatTokenizer } from '../chatTokenizerCore'
import { createAssetListHydration, serializeForCbsScan } from '../parser/assetListCbsCore'
import { createInlayScreen } from '../process/inlayScreenCore'
import * as generation from '../process/generationState'
import { languageEnglish } from '../../lang/en'
import type { Database } from '../storage/database.svelte'

export interface HeadlessCharacterOptions {
    diagnose?: import('../process/characterPipelineCore').CharacterPipelineRuntime['diagnose']
    database: Database
    characterId: string
    chatId: string
    request?: typeof import('../process/request/request').requestChatData
    transport?: { globalFetch: typeof import('../globalApi.svelte').globalFetch; fetchNative: typeof import('../globalApi.svelte').fetchNative }
    encode: typeof import('../tokenizer').encode
    embedding: Omit<import('../process/memory/hypaEmbeddingCore').HypaEmbeddingRuntime, 'getDatabase' | 'appendLastPath' | 'isContextModel' | 'getContextProvider'>
    getInlayAsset?: typeof import('../process/files/inlays').getInlayAsset
    observeImage?: (data: string) => Promise<string | undefined>
    loadAssetManifestItems?: typeof import('../globalApi.svelte').loadAssetManifestItems
    now?: () => number
    random?: () => number
    allocateId?: () => string
    timezone?: string
}
const unsupported = (feature = 'feature'): never => { throw Error('HEADLESS_UNSUPPORTED:' + feature) }

// One snapshot per job: no mutable browser selection, credentials, caches or
// memory state leak between characters. Full character algorithms are reused.
export function createHeadlessCharacter(options: HeadlessCharacterOptions) {
    const clone = <T>(value: T): T => structuredClone(value)
    const db = clone(options.database)
    const now = options.now ?? Date.now
    const random = options.random ?? Math.random
    const allocateId = options.allocateId ?? (() => crypto.randomUUID())
    const index = db.characters.findIndex(character => character.chaId === options.characterId)
    const character = db.characters[index]
    const chatIndex = character?.chats.findIndex(chat => chat.id === options.chatId) ?? -1
    if (index < 0 || chatIndex < 0) throw Error('HEADLESS_CHAT_MISSING')
    character.chatPage = chatIndex
    const getDatabase = () => db
    const getCurrentCharacter = () => character
    const getCurrentChat = () => character.chats[chatIndex]
    const state: any = { db }
    const selectedCharID = writable(index)
    const context = createCharacterContext({ getDatabase, selectedCharID, createBlankChar: () => unsupported('unknown-character-reference') })
    const modules = createModuleRuntime({ getDatabase, getCurrentCharacter, getCurrentChat, checkPersonaBinded: context.checkPersonaBinded })
    if (!options.loadAssetManifestItems && (character.additionalAssetManifest || modules.getModules().some(module => module.assetManifest))) unsupported('asset-manifest');
    const activeTriggers = [character.triggerscript ?? [], modules.getModuleTriggers()].flat()
    const effects = activeTriggers.flatMap(trigger => trigger.effect ?? []).filter(effect => effect.type !== 'v2Header')
    if (character.type !== 'character') unsupported('group-chat')
    if ((db.plugins?.length ?? 0) > 0) unsupported('plugins')
    if (effects.length > 0) unsupported('triggers-or-lua')
    if (db.presetChain) unsupported('preset-chain')
    if (character.viewScreen && character.viewScreen !== 'none') unsupported('emotion-or-image-generation')
    if (db.autoContinueChat || db.autoContinueMinTokens > 0) unsupported('automatic-continuation')
    if (character.prebuiltAssetCommand || db.dynamicAssets) unsupported('dynamic-assets')
    if (options.timezone) {
        const canonical = (zone?: string) => new Intl.DateTimeFormat('en', zone ? { timeZone: zone } : {}).resolvedOptions().timeZone
        if (canonical(options.timezone) !== canonical()) throw Error('HEADLESS_TIMEZONE_MISMATCH')
    }
    const bindings = createModelBindings(getDatabase)
    const mainModel = bindings.resolveClassicModelId(getCurrentChat(), 'model')
    if (!mainModel?.startsWith('xcustom:::') || !db.customModels?.some(model => model.id === mainModel)) unsupported('non-custom-dialogue-model')
    const getModelInfo = (id?: string | null) => resolveModelInfo(id, db, [], [], clone)
    if (modules.getModuleMcps().length) unsupported('mcp-tools')
    const requests = createHeadlessRequests({ getDatabase, getCurrentCharacter, getCurrentChat, bindings, getModelInfo, encode: options.encode, transport: options.transport })
    const request = options.request ?? requests.requestChatData
    const variables = createChatVariables({ DBState: state, selectedCharID, parseKeyValue: text.parseKeyValue })
    const arithmetic = createArithmetic(variables.getChatVar, variables.getGlobalChatVar)
    const cbs = createCbsParser({ DBState: state, selectedCharID, getDatabase, ...context, ...variables, ...arithmetic,
        getModules: modules.getModules, getModuleLorebooks: modules.getModuleLorebooks, getModelInfo,
        pickHashRand: text.pickHashRand, appVer: '2026.2.291', isNodeServer: true, clone, now, random,
        viewport: () => unsupported('viewport-cbs'), getCurrentTriggerId: () => null,
    })
    const { parseChatML } = createChatMLParser(cbs.risuChatParser)
    const unsupportedContext = () => unsupported('contextual-embedding')
    const embedding = createHypaEmbedding({ ...options.embedding, getDatabase, appendLastPath: text.appendLastPath,
        isContextModel: () => false, getContextProvider: unsupportedContext,
    })
    if (['voyageContext3', 'voyageContext4'].includes(db.hypaModel)) unsupported('contextual-embedding')
    const embeddingV2 = createHypaEmbeddingV2({ ...options.embedding, getDatabase, appendLastPath: text.appendLastPath,
        ...embedding, isContextModel: () => false, getContextProvider: unsupportedContext,
        localCapabilities: () => ({ gpu: false, cpuCores: 1, mobile: false }),
    })
    const memory = createHypaV3({ ...embedding, ...embeddingV2, getDatabase, getCurrentCharacter, getCurrentChat,
        similarity, contextHash, isContextModel: () => false, getContextProvider: unsupportedContext,
        parseChatML, requestChatData: request, ...bindings, random,
        chatCompletion: async () => unsupported('local-summarization'), unloadEngine: async () => {},
        hypaV3ProgressStore: writable(null),
    })
    const preset = getActiveHypaV3Preset(db, character, getCurrentChat())
    if (preset && preset.settings.summarizationModel !== 'subModel') unsupported('local-summarization')
    const pluginV2: any = Object.fromEntries(['editinput', 'editoutput', 'editprocess', 'editdisplay', 'chatOutput'].map(mode => [mode, new Set()]))
    const runLuaEditTrigger: any = async (_character, _mode, value) => value
    const runTrigger: any = async () => null // Capability gate above proves no active effects.
    const assets = createAssetListHydration({ getModules: modules.getModules,
        loadAssetManifestItems: options.loadAssetManifestItems ?? (async () => unsupported('asset-manifest')),
    })
    const emotion = writable({})
    const scripts = createCharacterScripts({ ...modules, ...cbs, ...embedding, ...assets, getDatabase, getCurrentCharacter, getCurrentChat,
        CharEmotion: emotion, selectedCharID, pluginV2, runLuaEditTrigger, runTrigger, clone, now,
        loadAssetManifestItems: options.loadAssetManifestItems ?? (async () => unsupported('asset-manifest')),
    })
    const lorebooks = createLorebookRuntime({ ...variables, DBState: state, selectedCharID,
        tokenize: async value => (await options.encode(value, mainModel)).length,
        risuChatParser: cbs.risuChatParser, findCharacterbyId: context.findCharacterbyId, findCharacterNameById: context.findCharacterNameById,
        pickHashRand: text.pickHashRand, getModuleLorebooks: modules.getModuleLorebooks, clone, random,
    })
    const { ChatTokenizer } = createChatTokenizer({ encode: options.encode, getDatabase, supportsInlayImage: () => false })
    const inlay = createInlayScreen({ Image: class { constructor() { unsupported('image-generation') } } as any,
        generateAIImage: async () => unsupported('image-generation'), writeInlayImage: async () => unsupported('image-generation'),
    })
    const runtime: any = { diagnose: options.diagnose, DBState: state, selectedCharID, CharEmotion: emotion, ChatTokenizer, language: languageEnglish,
        ...context, ...text, ...modules, ...bindings, ...cbs, ...scripts, ...memory, ...lorebooks, ...assets, ...inlay,
        ...createExampleMessages(cbs.risuChatParser), ...createChatNormalizer(allocateId),
        ...createModelLabel(getDatabase, getCurrentChat, bindings.resolveChatModelBinding, bindings.classicModelIdFor),
        ...createAdditionalInformation(embedding.HypaProcesser, getDatabase, context.getUserName),
        ...generation, getModelInfo, LLMFlags, getActiveHypaV3Preset, resolveModelPresetContextBudget, parseChatML,
        tokenize: async value => (await options.encode(value, mainModel)).length,
        tokenizeNum: value => options.encode(value, mainModel), requestChatData: request,
        getInlayAsset: options.getInlayAsset ?? (async () => unsupported('attachment-loader')),
        observeImage: options.observeImage, runImageEmbedding: async () => unsupported('vision-observation-unavailable'),
        runLuaEditTrigger, runTrigger, pluginV2, now, random, clone, snapshot: clone, v4: allocateId,
        setCurrentChat: chat => { character.chats[chatIndex] = chat },
        changeToPreset: () => unsupported('preset-chain'), stableDiff: async () => unsupported('image-generation'),
        alertError: () => { throw Error('HEADLESS_GENERATION_FAILED') }, notifyError: () => { throw Error('HEADLESS_GENERATION_FAILED') },
        sayTTS: async () => {}, // Device playback is a UI effect, never part of a server commit.
        notify: () => {}, // The durable outbox delivers only after commit.
        clearPendingSend: () => {}, registerPendingSend: () => {}, // Browser recovery markers are UI-owned.
        readImage: async () => unsupported('asset-loader'), forageStorage: {},
        resolvePrioritizedAssetManifestNames: async () => unsupported('asset-manifest'), serializeForCbsScan,
    }
    const pipeline = createCharacterPipeline(runtime)
    return { kind: 'shared-character-pipeline' as const, database: db, pipeline,
        async generate(arg: Parameters<typeof pipeline.sendChat>[1] = {}) {
            const before = getCurrentChat().message.length
            try {
                if (!await pipeline.sendChat(-1, arg)) throw Error('HEADLESS_GENERATION_FAILED')
                const chat = getCurrentChat()
                if (chat.message.length <= before) throw Error('HEADLESS_NO_MESSAGE')
                return { chat: clone(chat), messages: clone(chat.message.slice(before)), globalChatVariables: clone(db.globalChatVariables) }
            } finally { generation.endGeneration(generation.chatGenKey(options.chatId)) }
        },
    }
}

/** Resolve the same per-chat classic model for decision transport setup. */
export function resolveHeadlessModel(database: Database, characterId: string, chatId: string) {
    const character = database.characters.find(character => character.chaId === characterId)
    const chat = character?.chats.find(chat => chat.id === chatId)
    const id = createModelBindings(() => database).resolveClassicModelId(chat, 'model')
    return database.customModels?.find(model => model.id === id)
}
