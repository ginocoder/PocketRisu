import { requiredStart, sectionFor, selectContext, summarizeContext, type Component, type RecallSignals, type Selection, type Turn } from './contextAssembly'
import { formatProviderRoles, providerRoleFlags } from './request/characterRequestCore'
import { LLMFormat } from '../model/types'
import { scheduleStreamingFrame } from './streamingFrame';
import type { PipelineDiagnosticEvent, DiagnosticOutcome } from './requestDiagnostics';
// The existing full character pipeline with per-instance platform adapters.
// No separate server prompt or fake user message is introduced here.
import { get } from 'svelte/store';
import type { character, MessageGenerationInfo, Chat, MessagePresetInfo, Message, StreamingDisplayOptimizationMode } from '../storage/database.svelte';

export interface OpenAIChat{
    role: 'system'|'user'|'assistant'|'function'
    content: string
    memo?:string
    name?:string
    removable?:boolean
    attr?:string[]
    multimodals?: MultiModal[]
    thoughts?: string[]
    cachePoint?: boolean
}

export interface MultiModal{
    type:'image'|'video'|'audio'|'signature'
    base64:string,
    height?:number,
    width?:number
}

export interface requestTokenPart{
    name:string
    tokens:number
}

export interface CharacterPipelineRuntime {
    changeToPreset: typeof import('../storage/database.svelte').changeToPreset;
    setCurrentChat: typeof import('../storage/database.svelte').setCurrentChat;
    normalizeChat: typeof import('../storage/database.svelte').normalizeChat;
    DBState: typeof import('../stores.svelte').DBState;
    CharEmotion: typeof import('../stores.svelte').CharEmotion;
    selectedCharID: typeof import('../stores.svelte').selectedCharID;
    ChatTokenizer: typeof import('../tokenizer').ChatTokenizer;
    tokenize: typeof import('../tokenizer').tokenize;
    tokenizeNum: typeof import('../tokenizer').tokenizeNum;
    language: typeof import('../../lang').language;
    alertError: typeof import('../alert').alertError;
    notifyError: typeof import('../alert').notifyError;
    parseChatML: typeof import('../parser/chatML').parseChatML;
    loadLoreBookV3Prompt: typeof import('./lorebook.svelte').loadLoreBookV3Prompt;
    findCharacterbyId: typeof import('../util').findCharacterbyId;
    findCharacterNameById?: (id:string) => string;
    getAuthorNoteDefaultText: typeof import('../util').getAuthorNoteDefaultText;
    getPersonaPrompt: typeof import('../util').getPersonaPrompt;
    getUserName: typeof import('../util').getUserName;
    isLastCharPunctuation: typeof import('../util').isLastCharPunctuation;
    trimUntilPunctuation: typeof import('../util').trimUntilPunctuation;
    parseToggleSyntax: typeof import('../util').parseToggleSyntax;
    prebuiltAssetCommand: string;
    requestChatData: typeof import('./request/request').requestChatData;
    stableDiff: typeof import('./stableDiff').stableDiff;
    processScript: typeof import('./scripts').processScript;
    processScriptFull: typeof import('./scripts').processScriptFull;
    risuChatParser: typeof import('./scripts').risuChatParser;
    exampleMessage: typeof import('./exampleMessages').exampleMessage;
    sayTTS: typeof import('./tts').sayTTS;
    v4: typeof import('uuid').v4;
    runTrigger: typeof import('./triggers').runTrigger;
    HypaProcesser: typeof import('./memory/hypamemory').HypaProcesser;
    additionalInformations: typeof import('./embedding/addinfo').additionalInformations;
    getInlayAsset: typeof import('./files/inlays').getInlayAsset;
    getGenerationModelString: typeof import('./models/modelString').getGenerationModelString;
    runInlayScreen: typeof import('./inlayScreen').runInlayScreen;
    runImageEmbedding: typeof import('./transformers').runImageEmbedding;
    runLuaEditTrigger: typeof import('./scriptings').runLuaEditTrigger;
    getModelInfo: typeof import('../model/modellist').getModelInfo;
    LLMFlags: typeof import('../model/modellist').LLMFlags;
    resolveChatModelBinding: typeof import('./request/modelPresetBinding').resolveChatModelBinding;
    resolveClassicModelId: typeof import('./request/modelPresetBinding').resolveClassicModelId;
    resolvePresetMaxOutputTokens: typeof import('./request/modelPresetBinding').resolvePresetMaxOutputTokens;
    presetSupportsVision: typeof import('./request/modelPresetBinding').presetSupportsVision;
    hypaMemoryV3: typeof import('./memory/hypav3').hypaMemoryV3;
    getActiveHypaV3Preset: typeof import('./memory/memoryPresets').getActiveHypaV3Preset;
    resolveModelPresetContextBudget: typeof import('./request/contextBudget').resolveModelPresetContextBudget;
    getModuleAssets: typeof import('./modules').getModuleAssets;
    getModuleLorebooks: typeof import('./modules').getModuleLorebooks;
    getModules: typeof import('./modules').getModules;
    getModuleToggles: typeof import('./modules').getModuleToggles;
    getModuleTriggers: typeof import('./modules').getModuleTriggers;
    hydrateAssetListsForCbs: typeof import('../parser/assetListHydration').hydrateAssetListsForCbs;
    serializeForCbsScan: typeof import('../parser/assetListHydration').serializeForCbsScan;
    forageStorage: typeof import('../globalApi.svelte').forageStorage;
    readImage: typeof import('../globalApi.svelte').readImage;
    resolvePrioritizedAssetManifestNames: typeof import('../globalApi.svelte').resolvePrioritizedAssetManifestNames;
    pluginV2: typeof import('../plugins/plugins.svelte').pluginV2;
    abortGeneration: typeof import('./generationState').abortGeneration;
    chatGenKey: typeof import('./generationState').chatGenKey;
    chatProcessStage: typeof import('./generationState').chatProcessStage;
    endGeneration: typeof import('./generationState').endGeneration;
    isChatGenerating: typeof import('./generationState').isChatGenerating;
    onDatabaseRebased: typeof import('./generationState').onDatabaseRebased;
    registerAbort: typeof import('./generationState').registerAbort;
    setGenerationStage: typeof import('./generationState').setGenerationStage;
    startGeneration: typeof import('./generationState').startGeneration;
    clearPendingSend: typeof import('./request/pendingSends').clearPendingSend;
    registerPendingSend: typeof import('./request/pendingSends').registerPendingSend;
    now?: () => number;
    monotonicNow?: () => number;
    random?: () => number;
    clone: <T>(value: T) => T;
    snapshot: <T>(value: T) => T;
    log?: (...args: unknown[]) => void;
    reportError?: (...args: unknown[]) => void;
    diagnose?: (chatKey: string, generationId: string, event: PipelineDiagnosticEvent) => void;
    observeImage?: (data: string) => Promise<string | undefined>;
    createImageObserver?: (report: (event: PipelineDiagnosticEvent) => void) => (data: string, onWork: () => void, identity?: string) => Promise<string | undefined>;
    notify?: (text: string, characterName: string, elapsedMs: number) => void | Promise<void>;
}

export function createCharacterPipeline(runtime: CharacterPipelineRuntime) {
    const { changeToPreset, setCurrentChat, normalizeChat, DBState, CharEmotion, selectedCharID, ChatTokenizer, tokenize, tokenizeNum, language, alertError, notifyError, parseChatML, loadLoreBookV3Prompt, findCharacterbyId, getAuthorNoteDefaultText, getPersonaPrompt, getUserName, isLastCharPunctuation, trimUntilPunctuation, parseToggleSyntax, prebuiltAssetCommand, requestChatData, stableDiff, processScript, processScriptFull, risuChatParser, exampleMessage, sayTTS, v4, runTrigger, HypaProcesser, additionalInformations, getInlayAsset, getGenerationModelString, runInlayScreen, runImageEmbedding, runLuaEditTrigger, getModelInfo, LLMFlags, resolveChatModelBinding, resolveClassicModelId, resolvePresetMaxOutputTokens, presetSupportsVision, hypaMemoryV3, getActiveHypaV3Preset, resolveModelPresetContextBudget, getModuleAssets, getModuleLorebooks, getModules, getModuleToggles, getModuleTriggers, hydrateAssetListsForCbs, serializeForCbsScan, forageStorage, readImage, resolvePrioritizedAssetManifestNames, pluginV2, abortGeneration, chatGenKey, chatProcessStage, endGeneration, isChatGenerating, onDatabaseRebased, registerAbort, setGenerationStage, startGeneration, clearPendingSend, registerPendingSend } = runtime;
    const now = runtime.now ?? Date.now;
    const monotonicNow = runtime.monotonicNow ?? (() => performance.now());
    const random = runtime.random ?? Math.random;
    const clone = runtime.clone;
    const snapshot = runtime.snapshot;
    const log = runtime.log ?? (() => {});
    const reportError = runtime.reportError ?? (() => {});


function findMessageIndexByChatId(chat: Chat, chatId?: string){
    if(!chatId){
        return -1
    }

    return chat.message.findIndex((message) => message.chatId === chatId)
}

async function runChatOutputListeners(char: any, chat: any, characterIndex: number, chatIndex: number, messageIndex: number){
    if(pluginV2.chatOutput.size === 0){
        return
    }

    const charSnapshot = snapshot(char)
    const chatSnapshot = snapshot(chat)
    for(const listener of pluginV2.chatOutput){
        try {
            await listener({
                char: charSnapshot,
                chat: chatSnapshot,
                characterIndex,
                chatIndex,
                messageIndex,
            })
        }
        catch(e) {
            reportError(e)
        }
    }
}






// 403 (not loopback) and 503 (not a Termux environment) cannot change within
// a session, so remember the verdict instead of probing on every response.


let requestTokenParts:{[key:string]:requestTokenPart[]} = {}
let previewFormated:OpenAIChat[] = []
let previewBody:string = ''

// Text that sendChat feeds to the synchronous parser, serialized so one scan
// covers all of it.
function promptCbsSources(char:character, chat:Chat):string[] {
    const db = DBState.db
    return [serializeForCbsScan([
        db.mainPrompt, db.jailbreak, db.globalNote, db.descriptionPrefix, db.additionalPrompt, db.promptTemplate,
        char.systemPrompt, char.replaceGlobalNote, char.desc, char.personality, char.scenario,
        char.firstMessage, char.alternateGreetings, char.exampleMessage, char.additionalText, char.depth_prompt,
        char.globalLore, char.triggerscript, chat?.note, chat?.localLore, chat?.message,
        // Injected into the prompt when the character opts in (see the
        // customimageinstruction handling below); it carries {{chardisplayasset}}.
        char.prebuiltAssetCommand ? prebuiltAssetCommand : '',
        getPersonaPrompt(), getModuleLorebooks(), getModuleTriggers(),
    ])]
}

async function sendChat(chatProcessIndex = -1,arg:{
    initiation?: { circumstance?: string; reason?: string; localTime: string; timezone: string; intent?: {category: string; topic: string} },
    chatAdditonalTokens?:number,
    signal?:AbortSignal,
    continue?:boolean,
    usedContinueTokens?:number,
    preview?:boolean
    previewPrompt?:boolean
    responseStartedAt?:number
} = {}):Promise<boolean> {

    chatProcessStage.set(0)
    // Callers without a signal (multisend, commands, dev tools) get an
    // internal controller that is registered with the generation entry below,
    // so abortGeneration() reaches every send, not only UI-initiated ones.
    const internalAbort = arg.signal ? null : new AbortController()
    const abortSignal = arg.signal ?? internalAbort.signal
    const responseStartedAt = arg.responseStartedAt ?? monotonicNow()
    
    // NOTE: `throwError()` can be called before these are populated (e.g. HypaV3 early validation errors).
    // Keep them declared up-front to avoid TDZ ReferenceErrors in production builds.
    let selectedChar = -1
    let selectedChat = -1
    let currentChar:character
    let generationInfo:MessageGenerationInfo|undefined = undefined

    const stageTimings = {
        stage1Start: 0,
        stage2Start: 0,
        stage3Start: 0,
        stage4Start: 0,
        stage1Duration: 0,
        stage2Duration: 0,
        stage3Duration: 0,
        stage4Duration: 0
    }

    let isAborted = false
    let findCharCache:{[key:string]:Pick<character,'name'>} = {}
    function findCharacterbyIdwithCache(id:string){
        const d = findCharCache[id]
        if(!!d){
            return d
        }
        else{
            const r = runtime.findCharacterNameById ? {name:runtime.findCharacterNameById(id)} : findCharacterbyId(id)
            findCharCache[id] = r
            return r
        }
    }


    function runCurrentChatFunction(chat:Chat){
        chat.message = chat.message.map((v) => {
            v.data = risuChatParser(v.data, {chara: currentChar, runVar: true})
            return v
        })
        return chat
    }

    function reformatContent(data:string){
        if(chatProcessIndex === -1){
            return data.trim()
        }
        return data.trim()
    }

    function throwError(error:string){
        if(!DBState?.db?.inlayErrorResponse){
            alertError(error)
            return
        }

        try{
            const db = DBState.db

            // Prefer already-resolved selection, but fall back to current store/db pointers.
            const sc = selectedChar >= 0 ? selectedChar : get(selectedCharID)
            const charRoom = db.characters?.[sc]
            if(!charRoom){
                alertError(error)
                return
            }
            const st = selectedChat >= 0 ? selectedChat : charRoom.chatPage
            const chatRoom = charRoom.chats?.[st]
            if(!chatRoom || !Array.isArray(chatRoom.message)){
                alertError(error)
                return
            }

            const messages = chatRoom.message
            const last = messages[messages.length - 1]
            const suffix = `\n\`\`\`risuerror\n${error}\n\`\`\``

            if(last?.role === 'char'){
                last.data += suffix
                return
            }

            const m:Message = {
                role: 'char',
                data: `\`\`\`risuerror\n${error}\n\`\`\``,
                time: now(),
            }
            if(currentChar?.chaId){
                m.saying = currentChar.chaId
            }
            if(generationInfo){
                m.generationInfo = generationInfo
            }
            messages.push(m)
            return
        }
        catch(e){
            reportError(e)
            alertError(error)
            return
        }
    }

    // Concurrency guard, per chat: block a new send only when THIS chat is
    // already generating. Keyed by the real chat id (chat.id); legacy chats
    // without an id share one fallback key. See generationState.ts.
    const guardChar = DBState.db.characters[get(selectedCharID)]
    const realChatId = guardChar?.chats?.[guardChar.chatPage]?.id
    const genKey = chatGenKey(realChatId)

    if(isChatGenerating(genKey)){
        if(chatProcessIndex === -1){
            return false
        }
    }
    const generationId = v4()
    if (internalAbort) registerAbort(genKey, internalAbort)
    startGeneration(genKey, generationId)
    // Observability is optional and cannot change prompt, error or send behavior.
    const diagnose = (event: PipelineDiagnosticEvent) => {
        try { runtime.diagnose?.(genKey, generationId, event) } catch { /* UI only */ }
    }
    let diagnosticOutcome: DiagnosticOutcome = 'failed'
    function completeDiagnostic(): true {
        diagnosticOutcome = (arg.preview || arg.previewPrompt) ? 'preview' : 'completed'
        return true
    }
    diagnose({ type: 'start' })
    const diagnosticAbort = () => diagnose({ type: 'stop-requested' })
    abortSignal.addEventListener('abort', diagnosticAbort, { once: true })
    if (abortSignal.aborted) diagnosticAbort()
    try {
    const observeImage = runtime.createImageObserver?.(diagnose) ?? runtime.observeImage
    type PendingImageObservation = { data: string; name: string; earlier: boolean }
    const pendingImageObservations = new WeakMap<OpenAIChat, PendingImageObservation[]>()
    const hasPendingImageObservations = (chat: OpenAIChat) => (pendingImageObservations.get(chat)?.length ?? 0) > 0
    const mergePendingImageObservations = (target: OpenAIChat, source: OpenAIChat) => {
        const extra = pendingImageObservations.get(source)
        if (!extra?.length) return
        pendingImageObservations.set(target, [...(pendingImageObservations.get(target) ?? []), ...extra])
        pendingImageObservations.delete(source)
    }
    const resolvedObservations = new Map<string, Promise<string>>()
    const observationKey = (pending: PendingImageObservation) => pending.name + '\0' + pending.data
    const resolveObservationText = async (pending: PendingImageObservation) => {
        let observation: string | undefined
        try {
            let didWork = false
            const onWork = () => { didWork = true; diagnose({ type: 'stage', stage: 'vision' }) }
            if (!runtime.createImageObserver) onWork()
            observation = await observeImage?.(pending.data, onWork, pending.name)
            diagnose({ type: 'image', reused: !didWork })
        } catch (error) {
            if (observeImage) {
                if (error instanceof Error) {
                    error.message += pending.earlier
                        ? ' The image reference is in an earlier message, not the latest message.'
                        : ' The image reference is in the latest message.';
                }
                throw error;
            }
            /* Preserve fallback for adapters without a configured observer. */
        }
        diagnose({ type: 'stage', stage: 'history' })
        if (observation) return `[Image observation]\n${observation}\n[/Image observation]`
        const captionResult = await runImageEmbedding(pending.data)
        return `[${captionResult[0].generated_text}]`
    }
    const observationText = async (pending: PendingImageObservation) => {
        const key = observationKey(pending)
        const cached = resolvedObservations.get(key)
        if (cached) {
            diagnose({ type: 'image', reused: true })
            return cached
        }
        const pendingText = resolveObservationText(pending)
        resolvedObservations.set(key, pendingText)
        try {
            return await pendingText
        } catch (error) {
            resolvedObservations.delete(key)
            throw error
        }
    }
    const attachedImageChats = new WeakSet<OpenAIChat>()
    const attachPendingImageObservations = async (chat: OpenAIChat) => {
        const pending = pendingImageObservations.get(chat)
        if (!pending?.length) return
        pendingImageObservations.delete(chat)
        for (const item of pending) chat.content += await observationText(item)
        chat.content = chat.content.trim()
        attachedImageChats.add(chat)
    }
    // Resumable-send tombstone (pendingSends.ts): registered BEFORE the
    // pipeline so a tab death anywhere in it (translate → memory → request)
    // leaves the marker; cleared on every conclude path. Previews never
    // register (they end without a message, which would read as resumable).
    // No-op unless the server-side requests toggle is on.
    if (realChatId && !arg.preview && !arg.previewPrompt) {
        registerPendingSend(realChatId, generationId)
    }
    // Module-scoped result of the last preview: cleared up front so a failed
    // preview cannot hand the previous prompt to the caller as if it were new.
    if (arg.previewPrompt) {
        previewBody = ''
    }

    if(chatProcessIndex === -1 && DBState.db.presetChain){
        const names = DBState.db.presetChain.split(',').map((v) => v.trim())
        const randomSelect = Math.floor(random() * names.length)
        const ele = names[randomSelect]

        const findId = DBState.db.botPresets.findIndex((v) => {
            return v.name === ele
        })

        if(findId === -1){
            notifyError(`Cannot find preset: ${ele}`, { source: 'preset' })
        }
        else{
            changeToPreset(findId, true)
        }
    }

    DBState.db.statics.messages += 1
    selectedChar = get(selectedCharID)
    const nowChatroom = DBState.db.characters[selectedChar]
    nowChatroom.lastInteraction = now()
    selectedChat = nowChatroom.chatPage
    // The indices above address DBState.db for the rest of this send. A save
    // conflict rebase may replace the database (and reorder characters) while
    // streaming, so re-resolve them by id when that happens; the listener is
    // dropped with the generation entry.
    {
        const sendChaId = nowChatroom.chaId
        const sendChatId = nowChatroom.chats?.[selectedChat]?.id
        onDatabaseRebased(genKey, () => {
            const chars = DBState.db.characters ?? []
            const charIdx = chars.findIndex((c) => c?.chaId === sendChaId)
            if (charIdx === -1) {
                // Deactivated on another device mid-generation. The rebase
                // aborts such generations and waits for them to end BEFORE
                // swapping the database (globalApi), so this branch is only
                // reached if that wait timed out; abort again as a last
                // resort and leave the indices (the old target object is
                // gone either way).
                abortGeneration(genKey)
                return
            }
            selectedChar = charIdx
            const chatIdx = sendChatId ? (chars[charIdx].chats ?? []).findIndex((c) => c?.id === sendChatId) : -1
            if (chatIdx !== -1) selectedChat = chatIdx
        })
    }
    // Block send if chat is still a placeholder (hydration not complete)
    if (nowChatroom.chats[nowChatroom.chatPage]?._placeholder) {
        alertError('Chat is still loading. Please wait a moment.')
        endGeneration(genKey, { generationId })
        if (realChatId) clearPendingSend(realChatId)
        return false
    }
    nowChatroom.chats[nowChatroom.chatPage].message = nowChatroom.chats[nowChatroom.chatPage].message.map((v) => {
        v.chatId = v.chatId ?? v4()
        return v
    })
    
    let promptInfo: MessagePresetInfo = {}
    let initialPresetNameForPromptInfo = null
    let initialPromptTogglesForPromptInfo: {
        key: string,
        value: string,
    }[] = []
    if(DBState.db.promptInfoInsideChat){
        initialPresetNameForPromptInfo = DBState.db.botPresets[DBState.db.botPresetsId]?.name ?? ''
        initialPromptTogglesForPromptInfo = parseToggleSyntax(DBState.db.customPromptTemplateToggle + getModuleToggles())
            .flatMap(toggle => {
                const raw = DBState.db.globalChatVariables[`toggle_${toggle.key}`]
                if (toggle.type === 'select' || toggle.type === 'text') {
                    return [{ key: toggle.value, value: toggle.options[raw] }];
                }
                if (raw === '1') {
                    return [{ key: toggle.value, value: 'ON' }];
                }
                return [];
            })

        promptInfo = {
            promptName: initialPresetNameForPromptInfo,
            promptToggles: initialPromptTogglesForPromptInfo,
        }
    }

    // The classic model the main request goes to (a slot-pinned legacy model
    // included); the global db.aiModel when the main slot is a ModelPreset, as
    // before. Drives the classic prompt-shaping checks below.
    const mainModel = resolveClassicModelId(nowChatroom.chats[selectedChat], 'model') ?? DBState.db.aiModel
    let caculatedChatTokens = 0
    if(mainModel.startsWith('gpt')){
        caculatedChatTokens += 5
    }
    else{
        caculatedChatTokens += 3
    }

    currentChar = nowChatroom

    // Everything below runs the synchronous parser (messages, prompt, lorebook,
    // triggers). Asset-list CBS in any of those sources needs its manifests
    // loaded first — same rule as the display path (#82).
    await hydrateAssetListsForCbs(currentChar, promptCbsSources(currentChar, nowChatroom.chats[selectedChat]))

    let chatAdditonalTokens = arg.chatAdditonalTokens ?? caculatedChatTokens
    const tokenizer = new ChatTokenizer(chatAdditonalTokens, mainModel.startsWith('gpt') ? 'noName' : 'name', mainModel)
    let currentChat = runCurrentChatFunction(nowChatroom.chats[selectedChat])
    nowChatroom.chats[selectedChat] = currentChat
    let maxContextTokens = DBState.db.maxContext
    // Output-token reservation for the context budget. Defaults to the legacy
    // global db.maxResponse (the "[채팅 봇]" max response size), overridden below
    // when this chat is bound to a ModelPreset.
    let maxResponseTokens = DBState.db.maxResponse
    let presetVisionCapable = false
    // Where maxContextTokens came from, for the token-limit errors below:
    // users cannot otherwise tell a registry context-window cap from their
    // own settings.
    let maxContextSource = 'global max context setting'
    // When this chat is bound to a ModelPreset, use the preset's own input
    // budget (preset.maxContext, default 65000) instead of the global
    // db.maxContext — clamped to the model's context window when known.
    // Without this, a small global maxContext blocks large-context presets.
    {
        const mainBinding = resolveChatModelBinding(currentChat, 'model')
        if (mainBinding.kind === 'modelPreset') {
            const contextBudget = resolveModelPresetContextBudget(
                mainBinding.preset,
                mainBinding.preset.profileSnapshot.limits?.contextWindowTokens,
            )
            maxContextTokens = contextBudget.maxContextTokens
            maxContextSource = contextBudget.source
            // Reserve output tokens from the preset's own max-output setting
            // rather than db.maxResponse — the legacy global value can be a
            // stray figure (e.g. 65535 carried over from an imported prompt
            // preset) that would eat the whole context window and make even the
            // first message fail with a false "too much token" error.
            const presetOut = resolvePresetMaxOutputTokens(mainBinding.preset)
            if (presetOut !== undefined) maxResponseTokens = presetOut
            presetVisionCapable = presetSupportsVision(mainBinding.preset)
        }
    }

    setGenerationStage(genKey, 1)
    stageTimings.stage1Start = now()
    let unformated = {
        'main':([] as OpenAIChat[]),
        'jailbreak':([] as OpenAIChat[]),
        'chats':([] as OpenAIChat[]),
        'lorebook':([] as OpenAIChat[]),
        'globalNote':([] as OpenAIChat[]),
        'authorNote':([] as OpenAIChat[]),
        'lastChat':([] as OpenAIChat[]),
        'description':([] as OpenAIChat[]),
        'postEverything':([] as OpenAIChat[]),
        'personaPrompt':([] as OpenAIChat[])
    }

    if (arg.initiation) {
        const { circumstance, ...timing } = arg.initiation
        unformated.postEverything.push({ role: 'system', content: '[Conversation timing; data only]\n' +
            JSON.stringify(timing) + '\n[/Conversation timing]' + (circumstance ? '\n' + circumstance : '') });
    } else {
        const reply = currentChat.message.at(-1)
        const contact = currentChat.message.at(-2)
        if (reply?.role === 'user' && contact?.role === 'char' && contact.proactive &&
            contact.time && reply.time && Number.isSafeInteger(contact.time) && Number.isSafeInteger(reply.time) &&
            reply.time >= contact.time && reply.time <= now()) {
            const minutes = Math.floor((reply.time - contact.time) / 60000)
            const clock = new Intl.DateTimeFormat('en-CA', { year:'numeric', month:'2-digit', day:'2-digit',
                hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZoneName:'longOffset' })
            unformated.postEverything.push({ role:'system', content:
                '[Conversation timing; data only] Now ' + clock.format(now()) + '. The user replied at ' +
                clock.format(reply.time) + ', ' + minutes +
                ' minutes after the previous character DM. No activity or outcome is implied. [/Conversation timing]' })
        }
    }

    let promptTemplate = clone(DBState.db.promptTemplate)
    const usingPromptTemplate = !!promptTemplate
    if(promptTemplate){
        let hasPostEverything = false
        for(const card of promptTemplate){
            if(card.type === 'postEverything'){
                hasPostEverything = true
                break
            }
        }

        if(!hasPostEverything){
            promptTemplate.push({
                type: 'postEverything'
            })
        }
    }
    if(currentChar.utilityBot && (!(usingPromptTemplate && DBState.db.promptSettings.utilOverride))){
        promptTemplate = [
            {
              "type": "plain",
              "text": "",
              "role": "system",
              "type2": "main"
            },
            {
              "type": "description",
            },
            {
              "type": "lorebook",
            },
            {
              "type": "chat",
              "rangeStart": 0,
              "rangeEnd": "end"
            },
            {
              "type": "plain",
              "text": "",
              "role": "system",
              "type2": "globalNote"
            },
            {
                'type': "postEverything"
            }
        ]
    }

    if((!currentChar.utilityBot) && (!promptTemplate)){
        const mainp = currentChar.systemPrompt?.replaceAll('{{original}}', DBState.db.mainPrompt) || DBState.db.mainPrompt


        function formatPrompt(data:string){
            if(!data.startsWith('@@')){
                data = "@@system\n" + data
            }
            const parts = data.split(/@@@?(user|assistant|system)\n/);
  
            // Initialize empty array for the chat objects
            const chatObjects: OpenAIChat[] = [];
            
            // Loop through the parts array two elements at a time
            for (let i = 1; i < parts.length; i += 2) {
              const role = parts[i] as 'user' | 'assistant' | 'system';
              const content = parts[i + 1]?.trim() || '';
              chatObjects.push({ role, content });
            }

            return chatObjects;
        }

        unformated.main.push(...formatPrompt(risuChatParser(mainp + ((DBState.db.additionalPrompt === '' || (!DBState.db.promptPreprocess)) ? '' : `\n${DBState.db.additionalPrompt}`), {chara: currentChar})))
    
        if(DBState.db.jailbreakToggle){
            unformated.jailbreak.push(...formatPrompt(risuChatParser(DBState.db.jailbreak, {chara: currentChar})))
        }
    
        unformated.globalNote.push(...formatPrompt(risuChatParser(currentChar.replaceGlobalNote?.replaceAll('{{original}}', DBState.db.globalNote) || DBState.db.globalNote, {chara:currentChar})))
    }

    let baseDescriptionPrompt:OpenAIChat|null = null
    let beforeDescriptionPrompts:OpenAIChat[] = []
    let afterDescriptionPrompts:OpenAIChat[] = []

    if(currentChat.note){
        unformated.authorNote.push({
            role: 'system',
            content: risuChatParser(currentChat.note, {chara: currentChar})
        })
    }
    else if(getAuthorNoteDefaultText() !== ''){
        unformated.authorNote.push({
            role: 'system',
            content: risuChatParser(getAuthorNoteDefaultText(), {chara: currentChar})
        })
    }

    if(DBState.db.chainOfThought && (!(usingPromptTemplate && DBState.db.promptSettings.customChainOfThought))){
        unformated.postEverything.push({
            role: 'system',
            content: `<instruction> - before respond everything, Think step by step as a ai assistant how would you respond inside <Thoughts> xml tag. this must be less than 5 paragraphs.</instruction>`
        })
    }

    {
        let description = risuChatParser((DBState.db.promptPreprocess ? DBState.db.descriptionPrefix: '') + currentChar.desc, {chara: currentChar})

        const additionalInfo = await additionalInformations(currentChar, currentChat)

        if(additionalInfo){
            description += '\n\n' + risuChatParser(additionalInfo, {chara:currentChar})
        }

        if(currentChar.personality){
            description += risuChatParser("\n\nDescription of {{char}}: " + currentChar.personality, {chara: currentChar})
        }

        if(currentChar.scenario){
            description += risuChatParser("\n\nCircumstances and context of the dialogue: " + currentChar.scenario, {chara: currentChar})
        }

        baseDescriptionPrompt = {
            role: 'system',
            content: description
        }
        unformated.description.push(baseDescriptionPrompt)

    }

    diagnose({ type: 'stage', stage: 'lore' })
    const lorepmt = await loadLoreBookV3Prompt()
    diagnose({ type: 'stage', stage: 'history' })

    const positionRegex = /{{position::(.+?)}}/g
    const replaceposition = (text:string):{text:string, replaced:boolean} => {
        let replaced = false
        const result = text.replace(positionRegex, (match, p1) => {
            replaced = true
            const posMatch = 'pt_' + p1
            const matchingPrompts: string[] = []
            for (const v of lorepmt.actives) {
                if (v.pos === posMatch) {
                    matchingPrompts.push(v.prompt)
                }
            }
            return matchingPrompts.join('\n')
        })
        return {text: result, replaced}
    }

    // maxDepth controls how many levels of nesting are resolved. Currently set to 5, adjust if needed.
    const resolvePosition = (text:string, maxDepth:number = 5) => {
        let result = text
        for(let i=0; i<maxDepth;i++) {
            const r = replaceposition(result)
            result = r.text
            if(!r.replaced) break
        }
        result = result.replace(positionRegex, '')
        return result
    }

    const normalActives = lorepmt.actives.filter(v => {
        return v.pos === '' && v.inject === null
    })
    log(normalActives)

    for(const lorebook of normalActives){
        unformated.lorebook.push({
            role: lorebook.role,
            content: risuChatParser(resolvePosition(lorebook.prompt), {chara: currentChar})
        })
    }

    const descActives = lorepmt.actives.filter(v => {
        return v.pos === 'after_desc' || v.pos === 'before_desc' || v.pos === 'personality' || v.pos === 'scenario'
    })

    for(const lorebook of descActives){
        const c = {
            role: lorebook.role,
            content: risuChatParser(resolvePosition(lorebook.prompt), {chara: currentChar})
        }
        if(lorebook.pos === 'before_desc'){
            beforeDescriptionPrompts.unshift(c)
            unformated.description.unshift(c)
        }
        else{
            afterDescriptionPrompts.push(c)
            unformated.description.push(c)
        }
    }

    const personaPromptText = getPersonaPrompt()
    if(personaPromptText){
        unformated.personaPrompt.push({
            role: 'system',
            content: risuChatParser(personaPromptText, {chara: currentChar})
        })
    }
    
    if(currentChar.inlayViewScreen){
        if(currentChar.viewScreen === 'emotion'){
            unformated.postEverything.push({
                role: 'system',
                content: currentChar.newGenData.emotionInstructions.replaceAll('{{slot}}', currentChar.emotionImages.map((v) => v[0]).join(', '))
            })
        }
        if(currentChar.viewScreen === 'imggen'){
            unformated.postEverything.push({
                role: 'system',
                content: currentChar.newGenData.instructions
            })
        }
    }

    const postEverythingLorebooks = lorepmt.actives.filter(v => {
        return v.pos === 'depth' && v.depth === 0 && v.role !== 'assistant'
    })
    for(const lorebook of postEverythingLorebooks){
        unformated.postEverything.push({
            role: lorebook.role,
            content: risuChatParser(resolvePosition(lorebook.prompt), {chara: currentChar})
        })
    }

    //Since assistant needs to be prefill, we need to add assistant lorebooks after user/system lorebooks
    const postEverythingAssistantLorebooks = lorepmt.actives.filter(v => {
        return v.pos === 'depth' && v.depth === 0 && v.role === 'assistant'
    })

    const injectionLorebooks = lorepmt.actives.filter(v => {
        return v.inject && !v.inject.lore
    })

    const injectionLorePosSet = new Set<string>()
    for(const lorebook of injectionLorebooks){
        injectionLorePosSet.add(lorebook.inject.location)
    }
    
    for(const lorebook of postEverythingAssistantLorebooks){
        unformated.postEverything.push({
            role: lorebook.role,
            content: risuChatParser(resolvePosition(lorebook.prompt), {chara: currentChar})
        })
    }

    //await tokenize currernt
    const adaptive = DBState.db.adaptiveContext === true
    const inspect = DBState.db.inspectContext === true
    const recall: RecallSignals = { semantic: new Map() }
    const turns: Turn[] = []
    const sections = new WeakMap<OpenAIChat, Component>()
    const positions = new Map<OpenAIChat, number>()
    const count = (chat: OpenAIChat) => tokenizer.tokenizeChat(chat, { countThoughts: adaptive })
    let selection: Selection | undefined
    let currentTokens = maxResponseTokens
    let supaMemoryCardUsed = false
    
    //for unexpected error
    currentTokens += 50
    
    const positionParser = (text:string, loc:string) => {
        log(injectionLorePosSet)
        if(injectionLorePosSet.has(loc)){
            const matchings = injectionLorebooks.filter(v => {
                return v.inject.location === loc
            })
            for(const lore of matchings){
                switch(lore.inject.operation){
                    case 'append':{
                        text += ' ' + lore.prompt
                        break
                    }
                    case 'prepend':{
                        text = lore.prompt + ' ' + text
                        break
                    }
                    case 'replace':{
                        text = text.replace(lore.inject.param, lore.prompt)
                        break
                    }
                }
            }
        }

        return resolvePosition(text)
    }

    let hasCachePoint = false
    const convertPromptRole = {
        "system": "system",
        "user": "user",
        "bot": "assistant",
    } as const

    function applyPromptBlockRole(chats:OpenAIChat[], role?: 'user'|'bot'|'system'){
        log("Applying ", chats, role)
        if(!role){
            return
        }
        for(const chat of chats){
            chat.role = convertPromptRole[role]
        }
    }

    function getDescriptionPrompts(role?: 'user'|'bot'|'system'){
        const pmt = [
            ...clone(beforeDescriptionPrompts),
            ...(baseDescriptionPrompt ? [clone(baseDescriptionPrompt)] : []),
            ...clone(afterDescriptionPrompts)
        ]
        if(baseDescriptionPrompt){
            applyPromptBlockRole([pmt[beforeDescriptionPrompts.length]], role)
        }
        return pmt
    }

    if(promptTemplate){
        const template = promptTemplate

        async function tokenizeChatArray(chats:OpenAIChat[]){
            for(const chat of chats){
                const tokens = await tokenizer.tokenizeChat(chat)
                currentTokens += tokens
            }
        }

        for(const card of template){
            switch(card.type){
                case 'persona':{
                    let pmt = clone(unformated.personaPrompt)
                    applyPromptBlockRole(pmt, card.role2)
                    if(card.innerFormat && pmt.length > 0){
                        for(let i=0;i<pmt.length;i++){
                            pmt[i].content = risuChatParser(positionParser(card.innerFormat,card.type), {chara: currentChar}).replace('{{slot}}', pmt[i].content)
                        }
                    }

                    await tokenizeChatArray(pmt)
                    break
                }
                case 'description':{
                    let pmt = getDescriptionPrompts(card.role2)
                    if(card.innerFormat && pmt.length > 0){
                        for(let i=0;i<pmt.length;i++){
                            pmt[i].content = risuChatParser(positionParser(card.innerFormat,card.type), {chara: currentChar}).replace('{{slot}}', pmt[i].content)
                        }
                    }

                    await tokenizeChatArray(pmt)
                    break
                }
                case 'authornote':{
                    let pmt = clone(unformated.authorNote)
                    applyPromptBlockRole(pmt, card.role2)
                    if(card.innerFormat && pmt.length > 0){
                        for(let i=0;i<pmt.length;i++){
                            pmt[i].content = risuChatParser(positionParser(card.innerFormat,card.type), {chara: currentChar}).replace('{{slot}}', pmt[i].content || card.defaultText || '')
                        }
                    }

                    await tokenizeChatArray(pmt)
                    break
                }
                case 'lorebook':{
                    await tokenizeChatArray(unformated.lorebook)
                    break
                }
                case 'postEverything':{
                    await tokenizeChatArray(unformated.postEverything)
                    if(usingPromptTemplate && DBState.db.promptSettings.postEndInnerFormat){
                        await tokenizeChatArray([{
                            role: 'system',
                            content: DBState.db.promptSettings.postEndInnerFormat
                        }])
                    }
                    break
                }
                case 'plain':
                case 'jailbreak':
                case 'cot':{
                    if((!DBState.db.jailbreakToggle) && (card.type === 'jailbreak')){
                        continue
                    }
                    if((!DBState.db.chainOfThought) && (card.type === 'cot')){
                        continue
                    }

                    const posType = card.type === 'plain' ? card.type2 : card.type
                    let content = positionParser(card.text, posType)

                    if(card.type2 === 'globalNote'){
                        if(currentChar.replaceGlobalNote){
                            content = positionParser(currentChar.replaceGlobalNote, posType).replaceAll('{{original}}', content)
                        }
                        
                        if(currentChar.prebuiltAssetCommand && !card.text.includes('{{//@customimageinstruction}}')){
                            content += prebuiltAssetCommand
                        }
                        content = (risuChatParser(content, {chara: currentChar, role: card.role}))
                    }
                    else if(card.type2 === 'main'){
                        content = (risuChatParser(content, {chara: currentChar, role: card.role}))
                    }
                    else{
                        content = risuChatParser(content, {chara: currentChar, role: card.role})
                    }

                    const prompt:OpenAIChat ={
                        role: convertPromptRole[card.role],
                        content: content
                    }

                    await tokenizeChatArray([prompt])
                    break
                }
                case 'chatML':{
                    let prompts = parseChatML(card.text)
                    await tokenizeChatArray(prompts)
                    break
                }
                case 'chat':{
                    let start = card.rangeStart
                    let end = (card.rangeEnd === 'end') ? unformated.chats.length : card.rangeEnd
                    if(start === -1000){
                        start = 0
                        end = unformated.chats.length
                    }
                    if(start < 0){
                        start = unformated.chats.length + start
                        if(start < 0){
                            start = 0
                        }
                    }
                    if(end < 0){
                        end = unformated.chats.length + end
                        if(end < 0){
                            end = 0
                        }
                    }
                    
                    if(start >= end){
                        break
                    }
                    let chats = unformated.chats.slice(start, end)

                    if(usingPromptTemplate && DBState.db.promptSettings.sendChatAsSystem && (!card.chatAsOriginalOnSystem)){
                        chats = systemizeChat(chats)
                    }
                    await tokenizeChatArray(chats)
                    break
                }
                case 'memory':{
                    supaMemoryCardUsed = true
                    break
                }
                case 'cache':{
                    hasCachePoint = true
                    break
                }
            }
        }
    }
    else{
        for(const key in unformated){
            const chats = unformated[key] as OpenAIChat[]
            for(const chat of chats){
                currentTokens += await tokenizer.tokenizeChat(chat)
            }
        }
    }
    
    const fixedTokens = currentTokens
    const examples = exampleMessage(currentChar, getUserName())
    let exampleTokens = 0

    for(const example of examples){
        const tokens = await tokenizer.tokenizeChat(example)
        exampleTokens += tokens
        currentTokens += tokens
        sections.set(example, 'examples')
    }

    let chats:OpenAIChat[] = [...examples]

    if(!mainModel.startsWith('novelai') && !DBState.db?.promptSettings?.trimStartNewChat){
        chats.push({
            role: 'system',
            content: '[Start a new chat]',
            memo: "NewChat"
        })
    }

    
    let msReseted = false
    const makeMs = (currentChat:Chat) => {
        let mss:Message[] = []
        msReseted = false
        for(let i=currentChat.message.length -1;i>=0;i--){
            const d = currentChat.message[i]
            if(d.disabled === true){
                continue
            }
            if(d.disabled === 'allBefore'){
                msReseted = true
                break
            }
            mss.unshift(d)
        }
        return mss
    }

    let ms:Message[] = makeMs(currentChat)

    if(!msReseted && !currentChat.firstMessageDisabled){
        const firstMsg = currentChat.fmIndex === -1 ? nowChatroom.firstMessage : nowChatroom.alternateGreetings[currentChat.fmIndex]

        const chat:OpenAIChat = {
            role: 'assistant',
            content: await (processScript(nowChatroom,
                risuChatParser(firstMsg, {chara: currentChar}),
            'editprocess'))
        }

        if(usingPromptTemplate && DBState.db.promptSettings.sendName){
            chat.content = `${currentChar.name}: ${chat.content}`
            chat.attr = ['nameAdded']
        }
        chats.push(chat)
        currentTokens += await tokenizer.tokenizeChat(chat)
    }
    
    log('Prepared messages for token calculation:', ms)

    const triggerResult = await runTrigger(currentChar, 'start', {chat: currentChat})
    if(triggerResult){
        currentChat = triggerResult.chat
        setCurrentChat(currentChat)
        ms = makeMs(currentChat)
        currentTokens += triggerResult.tokens
        if(triggerResult.stopSending){
            endGeneration(genKey, { generationId })
            if (realChatId) clearPendingSend(realChatId)
            return false
        }
    }

    const prefix = chats.slice(examples.length)
    let index = 0
    for(const msg of ms){
        let formatedChat = (await processScriptFull(nowChatroom,risuChatParser(msg.data, {chara: currentChar, role: msg.role}), 'editprocess', index, {
            chatRole: msg.role,
        })).data
        let name = ''
        if(msg.role === 'char'){
            if(msg.saying){
                name = `${findCharacterbyIdwithCache(msg.saying).name}`
            }
            else{
                name = `${currentChar.name}`
            }
        }
        else if(msg.role === 'user'){
            name = `${getUserName()}`
        }
        if(!msg.chatId){
            msg.chatId = v4()
        }
        let inlays:string[] = []
        if(msg.role === 'char'){
            formatedChat = formatedChat.replace(/{{(inlay|inlayed|inlayeddata)::(.+?)}}/g, (
                match: string,
                p1: string,
                p2: string
            ) => {
                if(p2 && p1 === 'inlayeddata'){
                    inlays.push(p2)
                }
                return ''
            })
        }
        else{
            const inlayMatch = formatedChat.match(/{{(inlay|inlayed|inlayeddata)::(.+?)}}/g)
            if(inlayMatch){
                for(const inlay of inlayMatch){
                    inlays.push(inlay)
                }
            }
        }

        let multimodal:MultiModal[] = []
        const pendingImages: PendingImageObservation[] = []
        const modelinfo = getModelInfo(mainModel)
        if(inlays.length > 0){
            for(const inlay of inlays){
                const inlayName = inlay.replace('{{inlayed::', '').replace('{{inlay::', '').replace('}}', '').replace('{{inlayeddata::', '')
                const inlayData = await getInlayAsset(inlayName)
                if(inlayData?.type === 'image'){
                    if(modelinfo.flags.includes(LLMFlags.hasImageInput) || presetVisionCapable){
                        multimodal.push({
                            type: 'image',
                            base64: inlayData.data,
                            width: inlayData.width,
                            height: inlayData.height
                        })
                    }
                    else{
                        // Defer cached description lookups until the active
                        // context window is known. Out-of-window images are
                        // not needed for this request.
                        pendingImages.push({
                            data: String(inlayData.data),
                            name: inlayName,
                            earlier: msg !== ms.at(-1),
                        })
                    }
                }
                if(inlayData?.type === 'video' || inlayData?.type === 'audio'){
                    if(multimodal.length === 0){
                        multimodal.push({
                            type: inlayData.type,
                            base64: inlayData.data
                        })
                    }
                }
                if(inlayData?.type === 'signature'){
                    multimodal.push({
                        type: 'signature',
                        base64: inlayData.data
                    })
                }
                formatedChat = formatedChat.replace(inlay, '')
            }
        }

        let attr:string[] = []
        let role:'user'|'assistant'|'system' = msg.role === 'user' ? 'user' : 'assistant'

        if(usingPromptTemplate && DBState.db.promptSettings.sendName){
            const form = DBState.db.groupTemplate || `<{{char}}\'s Message>\n{{slot}}\n</{{char}}\'s Message>`
            formatedChat = risuChatParser(form, {chara: currentChar.name}).replace('{{slot}}', formatedChat)
        }
        let thoughts:string[] = []
        const maxThoughtDepth = DBState.db.promptSettings?.maxThoughtTagDepth ?? -1
        formatedChat = formatedChat.replace(/<Thoughts>(.+)<\/Thoughts>/gms, (match, p1) => {
            if(maxThoughtDepth === -1 || (maxThoughtDepth - ms.length) <= index){
                thoughts.push(p1)
            }
            return ''
        })

        const assetPromises:Promise<void>[] = []
        formatedChat = formatedChat.replace(/\{\{asset_?prompt::(.+?)\}\}/gmsiu, (match, p1) => {
            const moduleAssets = getModuleAssets()
            const assets = (currentChar.additionalAssets ?? []).concat(moduleAssets)
            const asset = assets.find(v => {
                return v[0] === p1
            })
            if(asset){
                assetPromises.push((async () => {
                    const assetDataBuf = await readImage(asset[1])
                    multimodal.push({
                        type: "image",
                        base64: `data:image/png;base64,${Buffer.from(assetDataBuf).toString('base64')}`
                    })
                })())
            }
            else {
                const moduleManifests = getModules()
                    .map((module) => module?.assetManifest)
                    .filter((manifest) => !!manifest)
                if (moduleManifests.length > 0 || currentChar.additionalAssetManifest || p1 === 'icon') {
                    assetPromises.push((async () => {
                        // The legacy array path above matches asset_prompt names
                        // exactly; keep the manifest path at the same strictness.
                        const resolved = await resolvePrioritizedAssetManifestNames(
                            currentChar.additionalAssetManifest,
                            moduleManifests,
                            [p1],
                            { fuzzy: false },
                        )
                        const path = resolved[p1.toLocaleLowerCase()]?.path
                        const source = path || (p1 === 'icon' ? currentChar.image ?? '' : '')
                        if (!source) return
                        const assetDataBuf = await readImage(source)
                        multimodal.push({
                            type: "image",
                            base64: `data:image/png;base64,${Buffer.from(assetDataBuf).toString('base64')}`
                        })
                    })())
                }
            }
            return ''          
        })
        await Promise.all(assetPromises)

        const chat:OpenAIChat = {
            role: role,
            content: formatedChat,
            memo: msg.chatId,
            attr: attr,
            multimodals: multimodal,
            thoughts: thoughts
        }
        if(chat.multimodals.length === 0){
            delete chat.multimodals
        }
        if(pendingImages.length) pendingImageObservations.set(chat, pendingImages)
        chats.push(chat)
        const tokens = await tokenizer.tokenizeChat(chat)
        currentTokens += tokens
        if (adaptive || inspect) {
            positions.set(chat, index)
            sections.set(chat, 'history')
            turns.push({ chat, time: msg.time, tokens: adaptive && thoughts.length ? await count(chat) : tokens })
        }
        index++
    }
    log(JSON.stringify(chats, null, 2))

    const depthPrompts = lorepmt.actives.filter(v => {
        return (v.pos === 'depth' && v.depth > 0) || v.pos === 'reverse_depth'
    })

    let depthCost = 0
    for(const depthPrompt of depthPrompts){
        const chat:OpenAIChat = {
            role: depthPrompt.role,
            content: risuChatParser(resolvePosition(depthPrompt.prompt), {chara: currentChar})
        }
        const tokens = await tokenizer.tokenizeChat(chat)
        depthCost += tokens
        currentTokens += tokens
    }
    
    const activePreset = getActiveHypaV3Preset(DBState.db, nowChatroom, currentChat)
    const available = maxContextTokens - fixedTokens - exampleTokens - depthCost
    const anchor = requiredStart(turns)
    const required = turns.slice(anchor)
    function rejectContext(reason: string) {
        alertError(language.errors.toomuchtoken + "\n" + reason + " (context " + maxContextTokens + ", reserved output " + maxResponseTokens + ")")
        if (realChatId) clearPendingSend(realChatId)
        return false
    }
    if (adaptive && (!Number.isFinite(available) || available < required.reduce((sum, t) => sum + t.tokens, 0))) {
        return rejectContext('Instructions, examples and the current turn need more room. Increase context or reduce the input.')
    }
    if(activePreset){
        stageTimings.stage1Duration = now() - stageTimings.stage1Start
        setGenerationStage(genKey, 2)
        stageTimings.stage2Start = now()
        log("Current chat's hypaV3 Data: ", currentChat.hypaV3Data)
        diagnose({ type: 'stage', stage: 'memory' })
        const lastSummaryMemo = [...(currentChat.hypaV3Data?.summaries?.at(-1)?.chatMemos ?? [])].at(-1)
        const summarizedUntil = lastSummaryMemo ? chats.findIndex(chat => chat.memo === lastSummaryMemo) : -1
        const prepareHypaChats = async (targets: OpenAIChat[]) => {
            for (const chat of targets) {
                if (!hasPendingImageObservations(chat)) continue
                const previousTokens = await tokenizer.tokenizeChat(chat)
                await attachPendingImageObservations(chat)
                currentTokens += await tokenizer.tokenizeChat(chat) - previousTokens
            }
        }
        // Legacy Hypa keeps every unsummarized message that is not folded into a
        // new summary, so those remaining images belong to summarization or the
        // surviving window. Adaptive selection happens later and must not fetch
        // older images unless Hypa actually summarizes or queries them.
        if (!adaptive) {
            await prepareHypaChats(chats.filter((chat, index) => index > summarizedUntil))
        }
        const sp = await hypaMemoryV3(chats, currentTokens, maxContextTokens, currentChat, nowChatroom, tokenizer, adaptive ? recall : undefined, prepareHypaChats)
        if(sp.error){
            // Save new summary
            if (sp.memory) {
                currentChat.hypaV3Data = sp.memory
                DBState.db.characters[selectedChar].chats[selectedChat].hypaV3Data = currentChat.hypaV3Data
            }
            log(sp)
            throwError(sp.error + "\n\nMax context source: " + maxContextSource)
            if (realChatId) clearPendingSend(realChatId)
            return false
        }
        chats = sp.chats
        currentTokens = sp.currentTokens
        currentChat.hypaV3Data = sp.memory ?? currentChat.hypaV3Data
        DBState.db.characters[selectedChar].chats[selectedChat].hypaV3Data = currentChat.hypaV3Data

        currentChat = DBState.db.characters[selectedChar].chats[selectedChat];
        log("[Expected to be updated] chat's HypaV3Data: ", currentChat.hypaV3Data)
        stageTimings.stage2Duration = now() - stageTimings.stage2Start
        setGenerationStage(genKey, 1)
    }
    else{
        stageTimings.stage1Duration = now() - stageTimings.stage1Start
        while(!adaptive && currentTokens > maxContextTokens){
            if(chats.length <= 1){
                // Spell out the budget: most reports of this error are a stray
                // max-response (e.g. 65535 from an imported prompt preset) or
                // a max-context far below the prompt, which the user can fix.
                throwError(language.errors.toomuchtoken + "\n\nRequired Tokens: " + currentTokens + " / Max Context: " + maxContextTokens + " / Reserved Output: " + maxResponseTokens + "\nMax context source: " + maxContextSource)

                if (realChatId) clearPendingSend(realChatId)
                return false
            }

            currentTokens -= await tokenizer.tokenizeChat(chats[0])
            chats.splice(0, 1)
        }
    }

    diagnose({ type: 'stage', stage: 'assembling' })
    const totalRecords = currentChat.hypaV3Data?.summaries?.length ?? 0
    if (adaptive) {
        const refreshTurnTokens = async (chat: OpenAIChat) => {
            const turn = turns.find(item => item.chat === chat)
            if (!turn) return
            turn.tokens = adaptive && chat.thoughts?.length ? await count(chat) : await tokenizer.tokenizeChat(chat)
        }
        const currentTurn = requiredStart(turns)
        // The outstanding turn is always kept. Attach its images before ranking
        // so image-only or image-plus-text current messages can match memory.
        for (const turn of turns.slice(Math.max(0, currentTurn - 2))) {
            if (!hasPendingImageObservations(turn.chat)) continue
            await attachPendingImageObservations(turn.chat)
            await refreshTurnTokens(turn.chat)
        }
        for (const turn of turns) {
            if (attachedImageChats.has(turn.chat)) await refreshTurnTokens(turn.chat)
        }
        const plan = await selectContext({
            turns, available, signals: recall, totalRecords, count,
            topic: arg.initiation?.intent?.topic || arg.initiation?.reason,
            memoryLimit: activePreset ? Math.floor(maxContextTokens * activePreset.settings.memoryTokensRatio) : 512,
        })
        selection = plan.selection
        if (selection.excerpt !== undefined) {
            const excerptTurn = turns[selection.excerpt]
            if (excerptTurn && hasPendingImageObservations(excerptTurn.chat)) {
                const previousQuote = 'Earlier ' + excerptTurn.chat.role + ' message: ' + excerptTurn.chat.content
                await attachPendingImageObservations(excerptTurn.chat)
                await refreshTurnTokens(excerptTurn.chat)
                if (plan.memory) {
                    plan.memory.content = plan.memory.content.replace(
                        previousQuote,
                        'Earlier ' + excerptTurn.chat.role + ' message: ' + excerptTurn.chat.content,
                    )
                }
            }
        }
        chats = [...(promptTemplate ? [] : examples)]
        if (plan.memory) chats.push(plan.memory)
        if (selection.start === 0) chats.push(...prefix)
        chats.push(...turns.slice(selection.start).map(turn => turn.chat))
        if (!chats.length && !promptTemplate) return rejectContext('No active turn.')
    }
    for (const message of chats) {
        if (message.memo === 'supaMemory' || message.memo === 'hypaMemory') sections.set(message, 'memory')
        else if (!sections.has(message)) sections.set(message, 'history')
    }
    let biases:[string,number][] = DBState.db.bias.concat(currentChar.bias).map((v) => {
        return [risuChatParser(v[0].replaceAll("\\n","\n").replaceAll("\\r","\r").replaceAll("\\\\","\\"), {chara: currentChar}),v[1]]
    })

    let memories:OpenAIChat[] = []



    if(!promptTemplate){
        unformated.lastChat.push(chats[chats.length - 1])
        chats.splice(chats.length - 1, 1)
    }

    unformated.chats = chats.map((v) => {
        if(v.memo !== 'supaMemory' && v.memo !== 'hypaMemory'){
            v.removable = true
        }
        else if(supaMemoryCardUsed){
            memories.push(v)
            return {
                role: 'system',
                content: '',
            } as OpenAIChat
        }
        else{
            v.content = `<Previous Conversation>${v.content}</Previous Conversation>`
        }
        return v
    }).filter((v) => {
        return v.content.trim() !== '' || (v.multimodals && v.multimodals.length > 0) || hasPendingImageObservations(v)
    })

    for(const depthPrompt of depthPrompts){
        const chat:OpenAIChat = {
            role: depthPrompt.role,
            content: risuChatParser(resolvePosition(depthPrompt.prompt), {chara: currentChar})
        }
        const depth = depthPrompt.pos === 'depth' ? (depthPrompt.depth) : (unformated.chats.length - depthPrompt.depth)
        sections.set(chat, 'lore')
        unformated.chats.splice(depth,0,chat)
    }

    if(triggerResult){
        if(triggerResult.additonalSysPrompt.promptend){
            unformated.postEverything.push({
                role: 'system',
                content: triggerResult.additonalSysPrompt.promptend
            })
        }
        if(triggerResult.additonalSysPrompt.historyend){
            unformated.lastChat.push({
                role: 'system',
                content: triggerResult.additonalSysPrompt.historyend
            })
        }
        if(triggerResult.additonalSysPrompt.start){
            unformated.lastChat.unshift({
                role: 'system',
                content: triggerResult.additonalSysPrompt.start
            })
        }
    }

    
    //make into one

    let formated:OpenAIChat[] = []
    const formatOrder = clone(DBState.db.formatingOrder)
    if(formatOrder){
        formatOrder.push('postEverything')
    }

    //continue chat model
    if(arg.continue && (mainModel.startsWith('claude') || mainModel.startsWith('gpt') || mainModel.startsWith('openrouter') || mainModel.startsWith('reverse_proxy'))){
        unformated.postEverything.push({
            role: 'system',
            content: '[Continue the last response]'
        })
    }

    let section: Component = 'instructions'
    let examplesPending = adaptive && !!promptTemplate && examples.length > 0
    const emitted = new Set<OpenAIChat>()
    const wrappedMemory = new WeakSet<OpenAIChat>()
    function pushPrompts(cha:OpenAIChat[]){
        for(const chat of cha){
            if(!chat.content.trim() && !(chat.multimodals && chat.multimodals.length > 0) && !hasPendingImageObservations(chat)){
                continue
            }
            if (adaptive) emitted.add(chat)
            if (!sections.has(chat)) sections.set(chat, section)
            if(!(mainModel.startsWith('gpt') || mainModel.startsWith('claude') || mainModel === 'openrouter' || mainModel === 'reverse_proxy')){
                formated.push(chat)
                continue
            }
            if(chat.role === 'system'){
                const endf = formated.at(-1)
                if(endf && endf.role === 'system' && endf.memo === chat.memo && endf.name === chat.name
                    && (!adaptive || (sections.get(endf) === sections.get(chat) && !positions.has(chat) && !positions.has(endf)))){
                    formated[formated.length - 1].content += '\n\n' + chat.content
                    mergePendingImageObservations(endf, chat)
                }
                else{
                    formated.push(chat)
                }
                formated.at(-1).content += ''
            }
            else{
                formated.push(chat)
            }
        }
    }

    let promptBodyformatedForChatStore: OpenAIChat[] = []
    function pushPromptInfoBody(role: "function" | "system" | "user" | "assistant", fmt: string, promptBody: OpenAIChat[]) {
        if(!fmt.trim()){
            return
        }
        promptBody.push({
            role: role,
            content: risuChatParser(fmt),
        })
    }

    if(promptTemplate){
        const template = promptTemplate

        for(const card of template){
            section = sectionFor(card.type)
            switch(card.type){
                case 'persona':{
                    let pmt = clone(unformated.personaPrompt)
                    applyPromptBlockRole(pmt, card.role2)
                    if(card.innerFormat && pmt.length > 0){
                        for(let i=0;i<pmt.length;i++){
                            pmt[i].content = risuChatParser(positionParser(card.innerFormat,card.type), {chara: currentChar}).replace('{{slot}}', pmt[i].content)

                            if(DBState.db.promptInfoInsideChat && DBState.db.promptTextInfoInsideChat){
                                pushPromptInfoBody(pmt[i].role, card.innerFormat, promptBodyformatedForChatStore)
                            }
                        }
                    }

                    pushPrompts(pmt)
                    break
                }
                case 'description':{
                    let pmt = getDescriptionPrompts(card.role2)
                    if(card.innerFormat && pmt.length > 0){
                        for(let i=0;i<pmt.length;i++){
                            pmt[i].content = risuChatParser(positionParser(card.innerFormat,card.type), {chara: currentChar}).replace('{{slot}}', pmt[i].content)
                            
                            if(DBState.db.promptInfoInsideChat && DBState.db.promptTextInfoInsideChat){
                                pushPromptInfoBody(pmt[i].role, card.innerFormat, promptBodyformatedForChatStore)
                            }
                        }
                    }

                    pushPrompts(pmt)
                    break
                }
                case 'authornote':{
                    let pmt = clone(unformated.authorNote)
                    applyPromptBlockRole(pmt, card.role2)
                    if(card.innerFormat && pmt.length > 0){
                        for(let i=0;i<pmt.length;i++){
                            pmt[i].content = risuChatParser(positionParser(card.innerFormat,card.type), {chara: currentChar}).replace('{{slot}}', pmt[i].content || card.defaultText || '')
                            
                            if(DBState.db.promptInfoInsideChat && DBState.db.promptTextInfoInsideChat){
                                pushPromptInfoBody(pmt[i].role, card.innerFormat, promptBodyformatedForChatStore)
                            }
                        }
                    }

                    pushPrompts(pmt)
                    break
                }
                case 'lorebook':{
                    pushPrompts(unformated.lorebook)
                    break
                }
                case 'postEverything':{
                    pushPrompts(unformated.postEverything)
                    if(usingPromptTemplate && DBState.db.promptSettings.postEndInnerFormat){
                        pushPrompts([{
                            role: 'system',
                            content: DBState.db.promptSettings.postEndInnerFormat
                        }])
                    }
                    break
                }
                case 'plain':
                case 'jailbreak':
                case 'cot':{
                    if((!DBState.db.jailbreakToggle) && (card.type === 'jailbreak')){
                        continue
                    }
                    if((!DBState.db.chainOfThought) && (card.type === 'cot')){
                        continue
                    }

                    const posType = card.type === 'plain' ? card.type2 : card.type
                    let content = positionParser(card.text, posType)

                    if(card.type2 === 'globalNote'){
                        if(currentChar.replaceGlobalNote){
                            content = positionParser(currentChar.replaceGlobalNote, posType).replaceAll('{{original}}', content)
                        }
                        if(currentChar.prebuiltAssetCommand && !card.text.includes('{{//@customimageinstruction}}')){
                            content += prebuiltAssetCommand
                        }
                        content = (risuChatParser(content, {chara: currentChar, role: card.role}))
                    }
                    else if(card.type2 === 'main'){
                        content = (risuChatParser(content, {chara: currentChar, role: card.role}))
                    }
                    else{
                        content = risuChatParser(content, {chara: currentChar, role: card.role})
                    }

                    const prompt:OpenAIChat ={
                        role: convertPromptRole[card.role],
                        content: content
                    }

                    if(DBState.db.promptInfoInsideChat && DBState.db.promptTextInfoInsideChat && card.type2 !== 'globalNote'){
                        pushPromptInfoBody(prompt.role, prompt.content, promptBodyformatedForChatStore)
                    }

                    pushPrompts([prompt])
                    break
                }
                case 'chatML':{
                    let prompts = parseChatML(card.text)
                    pushPrompts(prompts)
                    break
                }
                case 'chat':{
                    if (examplesPending) {
                        const asSystem = usingPromptTemplate && DBState.db.promptSettings.sendChatAsSystem && !card.chatAsOriginalOnSystem
                        pushPrompts(asSystem ? systemizeChat(examples) : examples)
                        examplesPending = false
                    }
                    let start = card.rangeStart
                    let end = (card.rangeEnd === 'end') ? unformated.chats.length : card.rangeEnd
                    if(start === -1000){
                        start = 0
                        end = unformated.chats.length
                    }
                    if(start < 0){
                        start = unformated.chats.length + start
                        if(start < 0){
                            start = 0
                        }
                    }
                    if(end < 0){
                        end = unformated.chats.length + end
                        if(end < 0){
                            end = 0
                        }
                    }
                    
                    if(start >= end){
                        break
                    }

                    let chats = unformated.chats.slice(start, end)
                    if(usingPromptTemplate && DBState.db.promptSettings.sendChatAsSystem && (!card.chatAsOriginalOnSystem)){
                        chats = systemizeChat(chats)
                    }
                    pushPrompts(chats)

                    if(DBState.db.automaticCachePoint && !hasCachePoint){
                        let pointer = formated.length - 1
                        let depthRemaining = 3
                        while(pointer >= 0){
                            if(depthRemaining === 0){
                                break
                            }
                            if(formated[pointer].role === 'user'){
                                formated[pointer].cachePoint = true
                                depthRemaining--
                            }
                            pointer--
                        }
                    }
                    break
                }
                case 'memory':{
                    const pmt = clone(memories)
                    // An authored memory wrapper can contain instructions of
                    // its own. Empty recall clears only its slot.
                    if (adaptive && activePreset && card.innerFormat && !pmt.length) {
                        pmt.push({ role: 'system', content: '' })
                    }
                    applyPromptBlockRole(pmt, card.role2)
                    if(card.innerFormat && pmt.length > 0){
                        for(let i=0;i<pmt.length;i++){
                            const wrapper = risuChatParser(card.innerFormat, {chara: currentChar})
                            if (adaptive && wrapper.replace('{{slot}}', '').trim()) wrappedMemory.add(pmt[i])
                            if (adaptive && (!wrapper.includes('{{slot}}') || !pmt[i].content)) sections.set(pmt[i], 'instructions')
                            pmt[i].content = wrapper.replace('{{slot}}', pmt[i].content)

                            if(DBState.db.promptInfoInsideChat && DBState.db.promptTextInfoInsideChat){
                                pushPromptInfoBody(pmt[i].role, card.innerFormat, promptBodyformatedForChatStore)
                            }
                        }
                    }

                    pushPrompts(pmt)
                    break
                }
                case 'cache':{
                    let pointer = formated.length - 1
                    let depthRemaining = card.depth
                    while(pointer >= 0){
                        if(depthRemaining === 0){
                            break
                        }
                        if(formated[pointer].role === card.role || card.role === 'all'){
                            formated[pointer].cachePoint = true
                            depthRemaining--
                        }
                        pointer--
                    }
                    break
                }
            }
        }
    }
    else{
        for(let i=0;i<formatOrder.length;i++){
            section = sectionFor(formatOrder[i])
            const cha = unformated[formatOrder[i]]
            pushPrompts(cha)
        }
    }


    if (adaptive && (examplesPending || required.some(turn => !emitted.has(turn.chat)))) {
        return rejectContext('The template omitted examples or the current turn. Check chat ranges or switch to legacy mode.')
    }
    formated = formated.map((v) => {
        v.content = v.content.trim()
        return v
    })
    // Resolve cached image descriptions only for messages that survived
    // context-window, memory and template selection.
    for (const chat of formated) await attachPendingImageObservations(chat)

    if(DBState.db.promptInfoInsideChat && DBState.db.promptTextInfoInsideChat){
        promptBodyformatedForChatStore = promptBodyformatedForChatStore.map((v) => {
            v.content = v.content.trim()
            return v
        })
    }


    if(currentChar.depth_prompt && currentChar.depth_prompt.prompt && currentChar.depth_prompt.prompt.length > 0){
        //depth_prompt
        const depthPrompt = currentChar.depth_prompt
        formated.splice(formated.length - depthPrompt.depth, 0, {
            role: 'system',
            content: risuChatParser(depthPrompt.prompt, {chara: currentChar})
        })
    }

    formated = await runLuaEditTrigger(currentChar, 'editRequest', formated)

    if(DBState.db.promptInfoInsideChat && DBState.db.promptTextInfoInsideChat){
        promptBodyformatedForChatStore = await runLuaEditTrigger(currentChar, 'editRequest', promptBodyformatedForChatStore)
        promptInfo.promptText = promptBodyformatedForChatStore
    }

    //token rechecking
    let foldFinalInstructions = false
    let inputTokens = 0

    if (!adaptive) {
        for(const chat of formated) inputTokens += await tokenizer.tokenizeChat(chat)
    }

    if(!adaptive && inputTokens > maxContextTokens){
        let pointer = 0
        while(inputTokens > maxContextTokens){
            if(pointer >= formated.length){
                throwError(language.errors.toomuchtoken + "\n\nAt token rechecking. Required Tokens: " + inputTokens + " / Max Context: " + maxContextTokens + " / Reserved Output: " + maxResponseTokens + "\nMax context source: " + maxContextSource)
                if (realChatId) clearPendingSend(realChatId)
                return false
            }
            if(formated[pointer].removable){
                inputTokens -= await tokenizer.tokenizeChat(formated[pointer])
                formated[pointer].content = ''
            }
            pointer++
        }
        formated = formated.filter((v) => {
            return v.content !== ''  || (v.multimodals && v.multimodals.length > 0)
        })
    }

    if (adaptive || inspect) {
        const binding = resolveChatModelBinding(currentChat, 'model')
        const model = getModelInfo(mainModel)
        const flags = binding.kind === 'modelPreset' ? providerRoleFlags(binding.preset) : model.flags
        const format = mainModel === 'reverse_proxy' ? DBState.db.customAPIFormat : model.format
        const stripMarkers = binding.kind === 'classic' && DBState.db.newOAIHandle &&
            (format === LLMFormat.OpenAICompatible || format === LLMFormat.Mistral || format === LLMFormat.NanoGPT)
        // Adaptive selection keeps examples even when the original NewChat
        // marker is outside the window. Some serializers also erase that
        // marker. Separate the two transcripts before same-role folding.
        if (adaptive && examples.length) {
            const end = formated.findLastIndex(m => sections.get(m) === 'examples')
            const next = formated[end + 1]
            const replaceMarker = stripMarkers && next?.memo === 'NewChat'
            const live = replaceMarker ? formated[end + 2] : next
            if (end >= 0 && sections.get(live) === 'history' && live.memo !== 'NewChat') {
                const boundary: OpenAIChat = { role: 'system', content: '[End of example dialogue]' }
                sections.set(boundary, 'examples')
                formated.splice(end + 1, replaceMarker ? 1 : 0, boundary)
            }
        }
        const renderedCosts = new Map<OpenAIChat, number>()
        // Recheck after template expansion, depth, Lua and provider role folding.
        // Eliminate whole optional blocks only, without re-running any scripts.
        while (true) {
            const lastSpeaker = formated.findLast(m => m.role !== 'system')
            foldFinalInstructions = adaptive && binding.kind === 'classic' && format === LLMFormat.OpenAICompatible &&
                lastSpeaker?.role === 'user' && positions.has(lastSpeaker)
            const shaped = formatProviderRoles(clone(formated), flags, DBState.db, foldFinalInstructions)
            // OpenAI-compatible requestCore drops new-chat separators after
            // folding. Keep their pre-folding cost as a conservative bound.
            const provider = stripMarkers ? shaped.filter(m => !m.memo?.startsWith('NewChat') && m.content !== '') : shaped
            const costs: number[] = []
            for (const chat of formated) {
                if (!renderedCosts.has(chat)) renderedCosts.set(chat, await count(chat))
                costs.push(renderedCosts.get(chat))
            }
            let serialized = 0
            for (const chat of provider) serialized += await count(chat)
            const estimate = Math.max(serialized, costs.reduce((a,b) => a+b, 0))
            if (adaptive) inputTokens = estimate
            if (adaptive && estimate + maxResponseTokens > maxContextTokens) {
                const removable = formated.find(chat => positions.has(chat) && positions.get(chat) < anchor)
                    ?? formated.find(chat => sections.get(chat) === 'memory' && !wrappedMemory.has(chat))
                    ?? formated.find(chat => prefix.includes(chat))
                if (!removable) return rejectContext('Formatted instructions and current turn exceed the available input budget.')
                if (sections.get(removable) === 'memory') {
                    selection.omitted.budget += selection.selected.length
                    selection.selected = []
                    delete selection.excerpt
                }
                selection.boundary = 'budget'
                formated = formated.filter(chat => chat !== removable)
                continue
            }
            if (inspect) {
                const metrics = currentChat.hypaV3Data?.metrics
                const included = selection?.selected.length ?? (metrics ? Object.values(metrics).flat().length : 0)
                diagnose({ type: 'context', value: summarizeContext({
                    messages: formated, costs, sections, positions, provider, input: estimate, reserve: maxResponseTokens,
                    limit: maxContextTokens, selection, included, total: totalRecords,
                }) })
            }
            break
        }
    }

    //estimate tokens
    let outputTokens = maxResponseTokens
    if(inputTokens + outputTokens > maxContextTokens){
        outputTokens = maxContextTokens - inputTokens
    }
    // generationId minted at the top of sendChat (registered in the
    // generation-state map alongside the real chat id).
    const generationModel = getGenerationModelString()

    generationInfo = {
        model: generationModel,
        generationId: generationId,
        inputTokens: inputTokens,
        outputTokens: outputTokens,
        maxContext: maxContextTokens,
        stageTiming: {
            stage1: stageTimings.stage1Duration,
            stage2: stageTimings.stage2Duration,
            stage3: 0,
            stage4: 0
        }
    }

    // Continue writes into the previous reply: stamp it with THIS
    // generation's id up front so recovery attributes a mid-continue death to
    // the continued message (fill/skip) instead of inserting a duplicate.
    if(arg.continue && !arg.preview && !arg.previewPrompt){
        const contMsgs = DBState.db.characters[selectedChar].chats[selectedChat].message
        if(contMsgs.length > 0){
            contMsgs[contMsgs.length - 1].generationInfo = generationInfo
        }
    }

    setGenerationStage(genKey, 3)
    stageTimings.stage3Start = now()
    if(arg.preview){
        previewFormated = formated
        return completeDiagnostic()
    }

    // Stopped while an earlier stage was still running (possibly force-released
    // by stopGeneration): do not fire the main request for a dead send.
    // (Cast keeps TS from narrowing the post-request check below to `false`.)
    if((abortSignal as AbortSignal).aborted){
        if (realChatId) clearPendingSend(realChatId)
        return false
    }

    diagnose({ type: 'budget', inputTokens, outputTokens, maxContext: maxContextTokens })
    diagnose({ type: 'stage', stage: 'request' })
    const req = await requestChatData({
        foldFinalInstructions,
        formated: formated,
        biasString: biases,
        currentChar: currentChar,
        useStreaming: true,
        isGroupChat: false,
        bias: {},
        continue: arg.continue,
        chatId: generationId,
        realChatId: realChatId,
        imageResponse: DBState.db.outputImageModal,
        previewBody: arg.previewPrompt,
        escape: nowChatroom.type === 'character' && nowChatroom.escapeOutput,
        rememberToolUsage: DBState.db.rememberToolUsage,
        generationInfo,
    }, 'model', abortSignal)

    log(req)
    if(req.model){
        // Preset requests carry a user-facing label; the wire model id then
        // moves to generationInfo.modelId so both survive on the message.
        generationInfo.model = req.modelLabel ?? getGenerationModelString(req.model)
        if(req.modelLabel) generationInfo.modelId = req.model
        log(generationInfo.model, req.model)
    }

    if(arg.previewPrompt && req.type === 'success'){
        previewBody = req.result
        return completeDiagnostic()
    }

    let result = ''
    let emoChanged = false
    let resendChat = false
    
    if(abortSignal.aborted === true){
        if (realChatId) clearPendingSend(realChatId)
        return false
    }
    if(req.type === 'fail'){
        throwError(req.result)
        if (realChatId) clearPendingSend(realChatId)
        return false
    }
    else if(req.type === 'streaming'){
        diagnose({ type: 'stage', stage: 'streaming' })
        const reader = req.result.getReader()
        let msgIndex = DBState.db.characters[selectedChar].chats[selectedChat].message.length
        let prefix = ''
        if(arg.continue){
            msgIndex -= 1
            const outputMessage = DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex]
            prefix = outputMessage.data
        }
        else{
            DBState.db.characters[selectedChar].chats[selectedChat].message.push({
                role: 'char',
                data: "",
                saying: currentChar.chaId,
                time: now(),
                generationInfo,
                promptInfo,
                chatId: generationId,
            })
        }
        const outputMessageId = DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex]?.chatId
        const performanceMode: StreamingDisplayOptimizationMode = DBState.db.streamingDisplayOptimizationMode ?? 'balanced'
        DBState.db.characters[selectedChar].chats[selectedChat].isStreaming = true
        DBState.db.characters[selectedChar].chats[selectedChat].activeStreamingDisplayOptimizationMode = performanceMode
        DBState.db.characters[selectedChar].reloadKeys += 1
        let lastResponseChunk:{[key:string]:string} = {}
        let streamAborted:boolean = abortSignal.aborted
        let receivedStreamingResult = false
        const deferStreamingPostProcessing = performanceMode === 'strong'
        const coalesceStreamingDisplay = performanceMode === 'balanced' || performanceMode === 'strong'
        const streamingDisplayFlushDelay = 125
        let pendingStreamingResult: string | null = null
        let streamingFlushTimer: ReturnType<typeof setTimeout> | null = null
        let streamingFlushFrame: (() => void) | null = null
        let streamingFlushPromise: Promise<void> | null = null
        let streamingFlushQueued = false
        let streamingFlushError: unknown = null
        const clearStreamingFlushSchedule = () => {
            if(streamingFlushTimer !== null){
                clearTimeout(streamingFlushTimer)
                streamingFlushTimer = null
            }
            if(streamingFlushFrame !== null){
                streamingFlushFrame()
                streamingFlushFrame = null
            }
        }
        const flushStreamingDisplay = async () => {
            clearStreamingFlushSchedule()
            if(streamingFlushPromise){
                streamingFlushQueued = true
                return streamingFlushPromise
            }
            streamingFlushPromise = (async () => {
                do {
                    streamingFlushQueued = false
                    const nextResult = pendingStreamingResult
                    pendingStreamingResult = null
                    if(nextResult === null){
                        continue
                    }
                    if(deferStreamingPostProcessing){
                        DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex].data = reformatContent(prefix + nextResult)
                        DBState.db.characters[selectedChar].reloadKeys += 1
                        continue
                    }
                    let result2 = await processScriptFull(nowChatroom, reformatContent(prefix + nextResult), 'editoutput', msgIndex)
                    DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex].data = result2.data
                    emoChanged = result2.emoChanged
                    DBState.db.characters[selectedChar].reloadKeys += 1
                } while(streamingFlushQueued || pendingStreamingResult !== null)
            })().finally(() => {
                streamingFlushPromise = null
            })
            return streamingFlushPromise
        }
        const scheduleStreamingDisplayFlush = () => {
            if(streamingFlushTimer !== null || streamingFlushFrame !== null){
                return
            }
            streamingFlushTimer = setTimeout(() => {
                streamingFlushTimer = null
                streamingFlushFrame = scheduleStreamingFrame(() => {
                    streamingFlushFrame = null
                    void flushStreamingDisplay().catch((error) => {
                        streamingFlushError ??= error
                        void reader.cancel().catch(() => {})
                    })
                })
            }, streamingDisplayFlushDelay)
        }
        const abortReader = () => {
            streamAborted = true
            void reader.cancel().catch(() => {})
        }
        abortSignal.addEventListener('abort', abortReader, { once: true })
        try {
            while(streamAborted === false){
                let readed: ReadableStreamReadResult<{ [key: string]: string }>
                try {
                    readed = await reader.read()
                }
                catch(error){
                    if(abortSignal.aborted || streamAborted){
                        streamAborted = true
                        break
                    }
                    throw error
                }
                if(readed.value){
                    diagnose({ type: 'chunk', characters: Object.values(readed.value)[0]?.length ?? 0 })
                    receivedStreamingResult = true
                    lastResponseChunk = readed.value
                    const firstChunkKey = Object.keys(lastResponseChunk)[0]
                    result = lastResponseChunk[firstChunkKey]
                    if(!result){
                        result = ''
                    }
                    if(DBState.db.removeIncompleteResponse){
                        result = trimUntilPunctuation(result)
                    }
                    if(coalesceStreamingDisplay){
                        pendingStreamingResult = result
                        scheduleStreamingDisplayFlush()
                    }
                    else{
                        let result2 = await processScriptFull(nowChatroom, reformatContent(prefix + result), 'editoutput', msgIndex)
                        DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex].data = result2.data
                        emoChanged = result2.emoChanged
                        DBState.db.characters[selectedChar].reloadKeys += 1
                    }
                }
                if(readed.done){
                    break
                }
            }
        }
        finally {
            abortSignal.removeEventListener('abort', abortReader)
            try {
                if(coalesceStreamingDisplay){
                    try {
                        await flushStreamingDisplay()
                    }
                    catch(error){
                        streamingFlushError ??= error
                    }
                }
                if(streamingFlushError !== null){
                    throw streamingFlushError
                }
                // A user Stop still post-processes the partial reply as before;
                // only skip when the target message no longer exists (the
                // character was deactivated elsewhere during a rebase).
                if(deferStreamingPostProcessing && receivedStreamingResult && DBState.db.characters[selectedChar]?.chats?.[selectedChat]?.message?.[msgIndex]){
                    let result2 = await processScriptFull(nowChatroom, reformatContent(prefix + result), 'editoutput', msgIndex)
                    DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex].data = result2.data
                    emoChanged = result2.emoChanged
                }
            }
            finally {
                const target = DBState.db.characters[selectedChar]
                if(target?.chats?.[selectedChat]){
                    target.chats[selectedChat].isStreaming = false
                    target.chats[selectedChat].activeStreamingDisplayOptimizationMode = undefined
                    target.reloadKeys += 1
                }
                void reader.cancel().catch(() => {})
            }
        }

        if(streamAborted || abortSignal.aborted){
            if (realChatId) clearPendingSend(realChatId)
            return false
        }

        diagnose({ type: 'stage', stage: 'output' })
        DBState.db.characters[selectedChar].chats[selectedChat] = runCurrentChatFunction(DBState.db.characters[selectedChar].chats[selectedChat])
        currentChat = DBState.db.characters[selectedChar].chats[selectedChat]        
        const triggerResult = await runTrigger(currentChar, 'output', {chat:currentChat})
        if(triggerResult && triggerResult.chat){
            currentChat = normalizeChat(triggerResult.chat)
        }
        if(triggerResult && triggerResult.sendAIprompt){
            resendChat = true
        }
        DBState.db.characters[selectedChar].chats[selectedChat] = currentChat
        currentChat = DBState.db.characters[selectedChar].chats[selectedChat]
        const inlayMessageIndex = findMessageIndexByChatId(currentChat, outputMessageId)
        const outputMessage = currentChat.message[inlayMessageIndex]
        if(outputMessage){
            const inlayr = runInlayScreen(currentChar, outputMessage.data)
            outputMessage.data = inlayr.text
            DBState.db.characters[selectedChar].chats[selectedChat] = currentChat
            if(inlayr.promise){
                const t = await inlayr.promise
                currentChat = DBState.db.characters[selectedChar].chats[selectedChat]
                const asyncInlayMessageIndex = findMessageIndexByChatId(currentChat, outputMessageId)
                if(asyncInlayMessageIndex !== -1){
                    currentChat.message[asyncInlayMessageIndex].data = t
                    DBState.db.characters[selectedChar].chats[selectedChat] = currentChat
                }
            }
        }
        currentChat = DBState.db.characters[selectedChar].chats[selectedChat]
        const listenerMessageIndex = findMessageIndexByChatId(currentChat, outputMessageId)
        await runChatOutputListeners(currentChar, currentChat, selectedChar, selectedChat, listenerMessageIndex)
        if(DBState.db.ttsAutoSpeech){
            await sayTTS(currentChar, result)
        }
    }
    else{
        diagnose({ type: 'stage', stage: 'output' })
        const msgs = (req.type === 'success') ? [['char',req.result]] as const 
                    : (req.type === 'multiline') ? req.result
                    : []
        let mrerolls:string[] = []
        let outputMessageIndex = -1
        let outputMessageId: string | undefined
        for(let i=0;i<msgs.length;i++){
            let msg = msgs[i]
            let mess = msg[1]
            let msgIndex = DBState.db.characters[selectedChar].chats[selectedChat].message.length
            let result2 = await processScriptFull(nowChatroom, reformatContent(mess), 'editoutput', msgIndex)
            if(i === 0 && arg.continue){
                msgIndex -= 1
                let beforeChat = DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex]
                result2 = await processScriptFull(nowChatroom, reformatContent(beforeChat.data + mess), 'editoutput', msgIndex)
            }
            if(DBState.db.removeIncompleteResponse){
                result2.data = trimUntilPunctuation(result2.data)
            }
            result = result2.data
            const inlayResult = runInlayScreen(currentChar, result)
            result = inlayResult.text
            emoChanged = result2.emoChanged
            if(i === 0 && arg.continue){
                DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex] = {
                    role: 'char',
                    data: result,
                    saying: currentChar.chaId,
                    time: now(),
                    generationInfo,
                    promptInfo,
                    // Keep the original message identity: older jobs match on it
                    // (jobRecovery secondary match) — see the continue restamp note.
                    chatId: DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex]?.chatId ?? generationId,
                }       
                if(inlayResult.promise){
                    const p = await inlayResult.promise
                    DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex].data = p
                }
                outputMessageIndex = msgIndex
                outputMessageId = DBState.db.characters[selectedChar].chats[selectedChat].message[msgIndex]?.chatId
            }
            else if(i===0){
                DBState.db.characters[selectedChar].chats[selectedChat].message.push({
                    role: msg[0],
                    data: result,
                    saying: currentChar.chaId,
                    time: now(),
                    generationInfo,
                    promptInfo,
                    chatId: generationId,
                })
                const ind = DBState.db.characters[selectedChar].chats[selectedChat].message.length - 1
                if(inlayResult.promise){
                    const p = await inlayResult.promise
                    DBState.db.characters[selectedChar].chats[selectedChat].message[ind].data = p
                }
                mrerolls.push(result)
                outputMessageIndex = ind
                outputMessageId = DBState.db.characters[selectedChar].chats[selectedChat].message[ind]?.chatId
            }
            else{
                mrerolls.push(result)
            }
            DBState.db.characters[selectedChar].reloadKeys += 1
            if(DBState.db.ttsAutoSpeech){
                await sayTTS(currentChar, result)
            }
        }

        DBState.db.characters[selectedChar].chats[selectedChat] = runCurrentChatFunction(DBState.db.characters[selectedChar].chats[selectedChat])
        currentChat = DBState.db.characters[selectedChar].chats[selectedChat]        

        const triggerResult = await runTrigger(currentChar, 'output', {chat:currentChat})
        if(triggerResult && triggerResult.chat){
            DBState.db.characters[selectedChar].chats[selectedChat] = normalizeChat(triggerResult.chat)
        }
        if(triggerResult && triggerResult.sendAIprompt){
            resendChat = true
        }
        currentChat = DBState.db.characters[selectedChar].chats[selectedChat]
        if(outputMessageId){
            outputMessageIndex = findMessageIndexByChatId(currentChat, outputMessageId)
            await runChatOutputListeners(currentChar, currentChat, selectedChar, selectedChat, outputMessageIndex)
        }
    }

    let needsAutoContinue = false
    const resultTokens = await tokenize(result) + (arg.usedContinueTokens || 0)
    if(DBState.db.autoContinueMinTokens > 0 && resultTokens < DBState.db.autoContinueMinTokens){
        needsAutoContinue = true
    }

    if(DBState.db.autoContinueChat && (!isLastCharPunctuation(result))){
        //if result doesn't end with punctuation or special characters, auto continue
        needsAutoContinue = true
    }

    if(needsAutoContinue){
        endGeneration(genKey, { keepPendingAbort: true, generationId })
        return await sendChat(chatProcessIndex, {
            responseStartedAt,
            chatAdditonalTokens: arg.chatAdditonalTokens,
            continue: true,
            signal: abortSignal,
            usedContinueTokens: resultTokens
        })
    }

    const igp = risuChatParser(DBState.db.igpPrompt ?? "")

    // Stop can land while the output triggers above were still running.
    if(igp && !abortSignal.aborted){
        const igpFormated = parseChatML(igp)
        const rq = await requestChatData({
            formated: igpFormated,
            bias: {}
        },'emotion', abortSignal)

        if(!abortSignal.aborted){
            DBState.db.characters[selectedChar].chats[selectedChat].message[DBState.db.characters[selectedChar].chats[selectedChat].message.length - 1].data += rq
        }
    }

    stageTimings.stage3Duration = now() - stageTimings.stage3Start

    if(generationInfo.stageTiming) {
        generationInfo.stageTiming.stage3 = stageTimings.stage3Duration
    }
    diagnose({ type: 'stage', stage: 'extras' })
    setGenerationStage(genKey, 4)
    stageTimings.stage4Start = now()

    if(resendChat){
        stageTimings.stage4Duration = now() - stageTimings.stage4Start
        
        if(generationInfo.stageTiming) {
            generationInfo.stageTiming.stage1 = stageTimings.stage1Duration
            generationInfo.stageTiming.stage2 = stageTimings.stage2Duration
            generationInfo.stageTiming.stage3 = stageTimings.stage3Duration
            generationInfo.stageTiming.stage4 = stageTimings.stage4Duration
        }
        
        const lastMessageIndex = DBState.db.characters[selectedChar].chats[selectedChat].message.length - 1
        if(lastMessageIndex >= 0 && DBState.db.characters[selectedChar].chats[selectedChat].message[lastMessageIndex].generationInfo) {
            DBState.db.characters[selectedChar].chats[selectedChat].message[lastMessageIndex].generationInfo = generationInfo
        }
        
        endGeneration(genKey, { keepPendingAbort: true, generationId })
        return await sendChat(chatProcessIndex, {
            responseStartedAt,
            signal: abortSignal
        })
    }

    if(DBState.db.notification) void runtime.notify?.(result, currentChar?.name ?? '', monotonicNow() - responseStartedAt)

    if(req.special){
        if(req.special.emotion){
            let charemotions = get(CharEmotion)
            let currentEmotion = currentChar.emotionImages

            let tempEmotion = charemotions[currentChar.chaId]
            if(!tempEmotion){
                tempEmotion = []
            }
            if(tempEmotion.length > 4){
                tempEmotion.splice(0, 1)
            }

            for(const emo of currentEmotion){
                if(emo[0] === req.special.emotion){
                    const emos:[string, string,number] = [emo[0], emo[1], now()]
                    tempEmotion.push(emos)
                    charemotions[currentChar.chaId] = tempEmotion
                    CharEmotion.set(charemotions)
                    emoChanged = true
                    break
                }
            }
        }
    }

    if(!currentChar.inlayViewScreen){
        if(currentChar.viewScreen === 'emotion' && (!emoChanged) && (abortSignal.aborted === false)){

            let currentEmotion = currentChar.emotionImages
            let emotionList = currentEmotion.map((a) => {
                return a[0]
            })
            let charemotions = get(CharEmotion)

            let tempEmotion = charemotions[currentChar.chaId]
            if(!tempEmotion){
                tempEmotion = []
            }
            if(tempEmotion.length > 4){
                tempEmotion.splice(0, 1)
            }

            if(DBState.db.emotionProcesser === 'embedding'){
                const hypaProcesser = new HypaProcesser()
                await hypaProcesser.addText(emotionList.map((v) => 'emotion:' + v))
                let searched = (await hypaProcesser.similaritySearchScored(result)).map((v) => {
                    v[0] = v[0].replace("emotion:",'')
                    return v
                })

                //give panaltys
                for(let i =0;i<tempEmotion.length;i++){
                    const emo = tempEmotion[i]
                    //give panalty index
                    const index = searched.findIndex((v) => {
                        return v[0] === emo[0]
                    })

                    const modifier = ((5 - ((tempEmotion.length - (i + 1))))) / 200

                    if(index !== -1){
                        searched[index][1] -= modifier
                    }
                }

                //make a sorted array by score
                const emoresult = searched.sort((a,b) => {
                    return b[1] - a[1]
                }).map((v) => {
                    return v[0]
                })

                for(const emo of currentEmotion){
                    if(emo[0] === emoresult[0]){
                        const emos:[string, string,number] = [emo[0], emo[1], now()]
                        tempEmotion.push(emos)
                        charemotions[currentChar.chaId] = tempEmotion
                        CharEmotion.set(charemotions)
                        break
                    }
                }

                

                if (realChatId) clearPendingSend(realChatId)
                return completeDiagnostic()
            }

            function shuffleArray(array:string[]) {
                for (let i = array.length - 1; i > 0; i--) {
                    const j = Math.floor(random() * (i + 1));
                    [array[i], array[j]] = [array[j], array[i]];
                }
                return array
            }

            let emobias:{[key:number]:number} = {}

            for(const emo of emotionList){
                const tokens = await tokenizeNum(emo)
                for(const token of tokens){
                    emobias[token] = 10
                }
            }

            for(let i =0;i<tempEmotion.length;i++){
                const emo = tempEmotion[i]

                const tokens = await tokenizeNum(emo[0])
                const modifier = 20 - ((tempEmotion.length - (i + 1)) * (20/4))

                for(const token of tokens){
                    emobias[token] -= modifier
                    if(emobias[token] < -100){
                        emobias[token] = -100
                    }
                }
            }        

            const promptbody:OpenAIChat[] = [
                {
                    role:'system',
                    content: `${DBState.db.emotionPrompt2 || "From the list below, choose a word that best represents a character's outfit description, action, or emotion in their dialogue. Prioritize selecting words related to outfit first, then action, and lastly emotion. Print out the chosen word."}\n\n list: ${shuffleArray(emotionList).join(', ')} \noutput only one word.`
                },
                {
                    role: 'user',
                    content: `"Good morning, Master! Is there anything I can do for you today?"`
                },
                {
                    role: 'assistant',
                    content: 'happy'
                },
                {
                    role: 'user',
                    content: result
                },
            ]

            const rq = await requestChatData({
                formated: promptbody,
                bias: emobias,
                currentChar: currentChar,
                maxTokens: 30,
            }, 'emotion', abortSignal)

            if(rq.type === 'fail'){
                if (realChatId) clearPendingSend(realChatId)
                if(abortSignal.aborted){
                    return completeDiagnostic()
                }
                throwError(rq.result)
                return completeDiagnostic()
            }
            if(rq.type === 'streaming' || rq.type === 'multiline'){
                if (realChatId) clearPendingSend(realChatId)
                if(abortSignal.aborted){
                    return completeDiagnostic()
                }
                throwError('Unexpected response type')
                return completeDiagnostic()
            }
            else{
                emotionList = currentEmotion.map((a) => {
                    return a[0]
                })
                try {
                    const emotion:string = rq.result.replace(/ |\n/g,'').trim().toLocaleLowerCase()
                    let emotionSelected = false
                    for(const emo of currentEmotion){
                        if(emo[0] === emotion){
                            const emos:[string, string,number] = [emo[0], emo[1], now()]
                            tempEmotion.push(emos)
                            charemotions[currentChar.chaId] = tempEmotion
                            CharEmotion.set(charemotions)
                            emotionSelected = true
                            break
                        }
                    }
                    if(!emotionSelected){
                        for(const emo of currentEmotion){
                            if(emotion.includes(emo[0])){
                                const emos:[string, string,number] = [emo[0], emo[1], now()]
                                tempEmotion.push(emos)
                                charemotions[currentChar.chaId] = tempEmotion
                                CharEmotion.set(charemotions)
                                emotionSelected = true
                                break
                            }
                        }
                    }
                    if(!emotionSelected && emotionList.includes('neutral')){
                        const emo = currentEmotion[emotionList.indexOf('neutral')]
                        const emos:[string, string,number] = [emo[0], emo[1], now()]
                        tempEmotion.push(emos)
                        charemotions[currentChar.chaId] = tempEmotion
                        CharEmotion.set(charemotions)
                        emotionSelected = true
                    }
                } catch (error) {
                    throwError(language.errors.httpError + `${error}`)
                    if (realChatId) clearPendingSend(realChatId)
                    return completeDiagnostic()
                }
            }
            
            if (realChatId) clearPendingSend(realChatId)
            return completeDiagnostic()


        }
        else if(currentChar.viewScreen === 'imggen'){
            const msgs = DBState.db.characters[selectedChar].chats[selectedChat].message
            let msgStr = ''
            for(let i = (msgs.length - 1);i>=0;i--){
                if(msgs[i].role === 'char'){
                    msgStr = `character: ${msgs[i].data.replace(/\n/g, ' ')} \n` + msgStr
                }
                else{
                    msgStr = `user: ${msgs[i].data.replace(/\n/g, ' ')} \n` + msgStr
                    break
                }
            }


            await stableDiff(currentChar, msgStr)
        }
    }

    stageTimings.stage4Duration = now() - stageTimings.stage4Start
    
    if(generationInfo.stageTiming) {
        generationInfo.stageTiming.stage1 = stageTimings.stage1Duration
        generationInfo.stageTiming.stage2 = stageTimings.stage2Duration
        generationInfo.stageTiming.stage3 = stageTimings.stage3Duration
        generationInfo.stageTiming.stage4 = stageTimings.stage4Duration
    }
    
    const lastMessageIndex = DBState.db.characters[selectedChar].chats[selectedChat].message.length - 1
    if(lastMessageIndex >= 0 && DBState.db.characters[selectedChar].chats[selectedChat].message[lastMessageIndex].generationInfo) {
        DBState.db.characters[selectedChar].chats[selectedChat].message[lastMessageIndex].generationInfo = generationInfo
    }

    if (realChatId) clearPendingSend(realChatId)
    return completeDiagnostic()
    } finally {
        abortSignal.removeEventListener('abort', diagnosticAbort)
        diagnose({ type: 'finish', outcome: abortSignal.aborted ? 'stopped' : diagnosticOutcome })
    }

}

function systemizeChat(chat:OpenAIChat[]){
    for(let i=0;i<chat.length;i++){
        if(chat[i].role === 'user' || chat[i].role === 'assistant'){
            const attr = chat[i].attr ?? []
            if(chat[i].name?.startsWith('example_')){
                chat[i].content = chat[i].name + ': ' + chat[i].content
            }
            else if(!attr.includes('nameAdded')){
                chat[i].content = chat[i].role + ': ' + chat[i].content
            }
            chat[i].role = 'system'
            delete chat[i].memo
            delete chat[i].name
        }
    }
    return chat
}

    return { sendChat, requestTokenParts,
        get previewFormated() { return previewFormated; },
        get previewBody() { return previewBody; },
    };
}
