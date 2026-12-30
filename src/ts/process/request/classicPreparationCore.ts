import type { requestDataArgument, RequestDataArgumentExtended } from './request';
import type { ModelModeExtended } from './parameterCore';
import type { Database } from '../../storage/database.svelte';
export function prepareClassicRequest(arg: requestDataArgument, model: ModelModeExtended, abortSignal: AbortSignal | null, classicModel: string | undefined, runtime: { db: Database; getModelInfo: typeof import('../../model/modellist').getModelInfo; reformater: typeof import('./request').reformater; clone: <T>(value: T) => T }) {
    const db = runtime.db;
    const targ: RequestDataArgumentExtended = arg;
    targ.aiModel = arg.staticModel ? arg.staticModel : (classicModel ?? db.aiModel)
    targ.modelInfo = runtime.getModelInfo(targ.aiModel)

    if(arg.blockPlugins && targ.modelInfo.id.startsWith('pluginmodel:::')){
        return {
            type: 'fail' as const,
            result: 'Plugin calls are blocked by the caller.'
        }
    }

    targ.formated = runtime.clone(arg.formated)
    targ.maxTokens = arg.maxTokens ??db.maxResponse
    targ.temperature = arg.temperature ?? (db.temperature / 100)
    targ.bias = arg.bias
    targ.currentChar = arg.currentChar
    targ.useStreaming = arg.forceStreaming ? true : db.useStreaming && arg.useStreaming
    targ.continue = arg.continue ?? false
    targ.biasString = arg.biasString ?? []
    targ.multiGen = ((db.genTime > 1 && targ.aiModel.startsWith('gpt') && (!arg.continue)) && (!arg.noMultiGen))
    targ.abortSignal = abortSignal
    targ.mode = model
    targ.extractJson = arg.extractJson ?? db.extractJson
    if(targ.aiModel === 'reverse_proxy'){
        targ.modelInfo.internalID = db.customProxyRequestModel
        targ.modelInfo.format = db.customAPIFormat
        targ.customURL = db.forceReplaceUrl
        targ.key = db.proxyKey
    }
    if(targ.aiModel.startsWith('xcustom:::')){
        const found = db.customModels.find(m => m.id === targ.aiModel)
        targ.customURL = found?.url
        targ.key = found?.key
    }


return targ;
}
