import { createOpenAIRequests } from '../process/request/openAI/requestCore'
import { createRequestParameters } from '../process/request/parameterCore'
import { createCharacterRequests } from '../process/request/characterRequestCore'
import { prepareClassicRequest } from '../process/request/classicPreparationCore'
import { LLMFlags, LLMFormat } from '../model/types'
import { risuEscape, risuUnescape } from '../parser/escape'
import { toLogSource } from '../process/request/logSource'
import { isLocalNetworkUrl } from '../network/localNetwork'
import { languageEnglish } from '../../lang/en'
import type { Database, Chat, character } from '../storage/database.svelte'
import type { requestDataArgument, requestDataResponse } from '../process/request/request'
import type { ModelModeExtended } from '../process/request/parameterCore'

export function createHeadlessRequests(runtime: {
    getDatabase: () => Database
    getCurrentChat: () => Chat
    getCurrentCharacter: () => character
    bindings: ReturnType<typeof import('../process/request/modelPresetBindingCore').createModelBindings>
    getModelInfo: typeof import('../model/modellist').getModelInfo
    encode: typeof import('../tokenizer').encode
    transport?: { globalFetch: typeof import('../globalApi.svelte').globalFetch; fetchNative: typeof import('../globalApi.svelte').fetchNative }
}) {
    const unsupported = (feature = 'provider-feature'): never => { throw Error('HEADLESS_UNSUPPORTED:' + feature) }
    const clone = <T>(value: T): T => structuredClone(value)
    const params = createRequestParameters(runtime.getDatabase)
    const provider = createOpenAIRequests({
        language: languageEnglish, notifyError: () => unsupported(), getDatabase: runtime.getDatabase, LLMFlags, LLMFormat,
        strongBan: () => unsupported('token-ban'), tokenizeNum: value => runtime.encode(value), getFreeOpenRouterModels: () => unsupported(),
        fetchNative: (...args) => runtime.transport ? runtime.transport.fetchNative(...args) : unsupported('transport'),
        globalFetch: (...args) => runtime.transport ? runtime.transport.globalFetch(...args) : unsupported('transport'),
        textifyReadableStream: stream => new Response(stream).text(), isLocalNetworkUrl,
        simplifySchema: () => unsupported(), extractJSON: () => unsupported(), getOpenAIJSONSchema: () => unsupported(), applyChatTemplate: () => unsupported(),
        supportsInlayImage: () => false, callTool: () => unsupported(), decodeToolCall: () => unsupported(), encodeToolCall: () => unsupported(),
        toLogSource, ...params, clone,
    })
    let outer: ReturnType<typeof createCharacterRequests>
    const requestChatDataMain = async (arg: requestDataArgument, mode: ModelModeExtended, signal: AbortSignal = null): Promise<requestDataResponse> => {
        const db = runtime.getDatabase()
        const binding = runtime.bindings.resolveChatModelBinding(runtime.getCurrentChat(), mode, arg.moduleId)
        if (binding.kind !== 'classic') unsupported('model-preset')
        const model = arg.staticModel || runtime.bindings.classicModelIdFor(binding as any, mode, db)
        const custom = db.customModels?.find(custom => custom.id === model)
        if (!model?.startsWith('xcustom:::') || !custom || custom.format !== LLMFormat.OpenAICompatible) unsupported(mode === 'memory' ? 'memory-model' : 'dialogue-model')
        if (db.jsonSchemaEnabled || arg.schema) unsupported('json-schema')
        if (arg.extractJson || db.extractJson) unsupported('json-extraction')
        if (db.useInstructPrompt) unsupported('instruct-prompt')
        if (arg.tools?.length) unsupported('tools')
        const prepared = prepareClassicRequest(arg, mode, signal, model, {
            db, getModelInfo: runtime.getModelInfo, reformater: (...args) => outer.reformater(...args), clone,
        })
        if ('type' in prepared) return prepared
        prepared.formated = outer.reformater(prepared.formated, prepared.modelInfo, arg.foldFinalInstructions)
        return provider.requestOpenAI(prepared)
    }
    outer = createCharacterRequests({
        getDatabase: runtime.getDatabase, getCurrentCharacter: runtime.getCurrentCharacter, getCurrentChat: runtime.getCurrentChat,
        getTools: async () => [], pluginV2: { replacerbeforeRequest: new Set(), replacerafterRequest: new Set() } as any,
        risuEscape, risuUnescape, runTrigger: async () => null,
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), requestChatDataMain, clone,
    })
    return outer
}
