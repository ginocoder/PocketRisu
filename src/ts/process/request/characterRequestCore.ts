import type { requestDataArgument, requestDataResponse } from './request';
import type { ModelModeExtended } from './parameterCore';
import type { OpenAIChat } from '../characterPipelineCore';
import { LLMFlags, type LLMModel } from '../../model/types';
export interface CharacterRequestRuntime {
    getDatabase: typeof import('../../storage/database.svelte').getDatabase;
    getCurrentChat: typeof import('../../storage/database.svelte').getCurrentChat;
    getCurrentCharacter: typeof import('../../storage/database.svelte').getCurrentCharacter;
    getTools: typeof import('../mcp/mcp').getTools;
    pluginV2: typeof import('../../plugins/plugins.svelte').pluginV2;
    risuEscape: typeof import('../../parser/parser.svelte').risuEscape;
    risuUnescape: typeof import('../../parser/parser.svelte').risuUnescape;
    runTrigger: typeof import('../triggers').runTrigger;
    sleep: typeof import('../../util').sleep;
    requestChatDataMain: typeof import('./request').requestChatDataMain;
    onAttempt?: (generationId?: string) => void;
    clone: <T>(value: T) => T;
    log?: (...args: unknown[]) => void;
    warn?: (...args: unknown[]) => void;
    reportError?: (...args: unknown[]) => void;
}

export function createCharacterRequests(runtime: CharacterRequestRuntime) {
async function requestChatData(arg:requestDataArgument, model:ModelModeExtended, abortSignal:AbortSignal=null):Promise<requestDataResponse> {
    const db = runtime.getDatabase()
    const fallBackModels:string[] = runtime.clone(db?.fallbackModels?.[model] ?? [])
    const tools = arg.tools ?? (await runtime.getTools())
    fallBackModels.push('')
    let da:requestDataResponse

    if(arg.escape){
        arg.useStreaming = false
        runtime.warn?.('Escape is enabled, disabling streaming')
    }

    const originalFormated = runtime.clone(arg.formated).map(m => {
        m.content = runtime.risuUnescape(m.content)
        return m
    })

    for(let fallbackIndex=0;fallbackIndex<fallBackModels.length;fallbackIndex++){
        let trys = 0
        arg.formated = runtime.clone(originalFormated)

        if(fallbackIndex !== 0 && !fallBackModels[fallbackIndex]){
            continue
        }

        while(true){
            
            if(abortSignal?.aborted){
                return {
                    type: 'fail',
                    result: 'Aborted'
                }
            }
    
            if(runtime.pluginV2.replacerbeforeRequest.size > 0){
                for(const replacer of runtime.pluginV2.replacerbeforeRequest){
                    arg.formated = await replacer(arg.formated, model)
                }
            }
            
            try{
                const currentChar = runtime.getCurrentCharacter()
                if(currentChar){
                    const perf = performance.now()
                    const d = await runtime.runTrigger(currentChar, 'request', {
                        chat: runtime.getCurrentChat(),
                        displayMode: true,
                        displayData: JSON.stringify(arg.formated)
                    })
        
                    const got = JSON.parse(d.displayData)
                    if(!got || !Array.isArray(got)){
                        throw new Error('Invalid return')
                    }
                    arg.formated = got
                    runtime.log?.('Trigger time', performance.now() - perf)
                }
            }
            catch(e){
                runtime.reportError?.(e)
            }
            
    
            if (model === 'model') {
                try { runtime.onAttempt?.(arg.chatId) } catch { /* Diagnostics cannot affect inference. */ }
            }
            da = await runtime.requestChatDataMain({
                ...arg,
                staticModel: fallBackModels[fallbackIndex],
                tools: tools,
            }, model, abortSignal)

            // A ModelPreset response that already executed tools must be returned
            // as-is and NEVER re-run: the side effects (possibly writes) are done.
            // This guard runs BEFORE the abort check and the success-path retries
            // (banned charset / blank fallback) — otherwise a follow-up abort or a
            // ban/blank hit would discard the result and the outer loop would
            // replay the prompt, double-executing tools. after-replacers still run
            // (transform only), but in a try/catch so a throwing plugin can't lose
            // the side-effect record either.
            if(da.type === 'success' && da.toolExecuted){
                if(arg.escape) da.result = runtime.risuEscape(da.result)
                for(const replacer of runtime.pluginV2.replacerafterRequest){
                    try { da.result = await replacer(da.result, model) }
                    catch(e){ runtime.reportError?.('[ModelPreset] after-replacer failed', e) }
                }
                return {
                    ...da,
                    model: fallBackModels[fallbackIndex] || da.model
                }
            }

            if(abortSignal?.aborted){
                return {
                    type: 'fail',
                    result: 'Aborted'
                }
            }

            if(da.type === 'success' && arg.escape){
                da.result = runtime.risuEscape(da.result)
            }

            if(da.type === 'success' && runtime.pluginV2.replacerafterRequest.size > 0){
                for(const replacer of runtime.pluginV2.replacerafterRequest){
                    da.result = await replacer(da.result, model)
                }
            }

            if(da.type === 'success' && db.banCharacterset?.length > 0){
                let failed = false
                for(const set of db.banCharacterset){
                    runtime.log?.(set)
                    const checkRegex = new RegExp(`\\p{Script=${set}}`, 'gu')
    
                    if(checkRegex.test(da.result)){
                        trys += 1
                        failed = true
                        break
                    }
                }
    
                if(failed){
                    continue
                }
            }
    
            if(da.type === 'success' && fallbackIndex !== fallBackModels.length-1 && db.fallbackWhenBlankResponse){
                if(da.result.trim() === ''){
                    break
                }
            }
    
            if(da.type !== 'fail' || da.noRetry){
                return {
                    ...da,
                    // fallBackModels[fallbackIndex] is '' for the primary (non-fallback)
                    // attempt; keep the dispatcher's own model label (e.g. a ModelPreset
                    // name) instead of clobbering it with the empty sentinel.
                    model: fallBackModels[fallbackIndex] || da.model
                }
            }
    
            if(da.failByServerError){
                await runtime.sleep(1000)
                if(db.antiServerOverloads){
                    trys -= 0.5 // reduce trys by 0.5, so that it will retry twice as much
                }
            }
            
            trys += 1
            if(trys > db.requestRetrys){
                const isPluginModel = da.model === 'custom' || da.model?.startsWith('pluginmodel:::')
                if(fallbackIndex === fallBackModels.length-1 || isPluginModel){
                    return da
                }
                break
            }
        }   
    }


    return da ?? {
        type: 'fail',
        result: "All models failed"
    }
}

function reformater(formated: OpenAIChat[], modelInfo: LLMModel | LLMFlags[], foldFinalInstructions = false) {
    return formatProviderRoles(formated, Array.isArray(modelInfo) ? modelInfo : modelInfo.flags, runtime.getDatabase(), foldFinalInstructions)
}

return { requestChatData, reformater };
}

export function formatProviderRoles(formated: OpenAIChat[], flags: LLMFlags[], db: ReturnType<CharacterRequestRuntime['getDatabase']>, foldFinalInstructions = false) {
    let systemPrompt:OpenAIChat|null = null

    if(!flags.includes(LLMFlags.hasFullSystemPrompt)){
        if(flags.includes(LLMFlags.hasFirstSystemPrompt)){
            while(formated.length > 0 && formated[0].role === 'system'){
                if(systemPrompt){
                    systemPrompt.content += '\n\n' + formated[0].content
                }
                else{
                    systemPrompt = formated[0]
                }
                formated = formated.slice(1)
            }
        }

        // Remember the original boundary before system messages become user turns.
        const last = foldFinalInstructions ? formated.findLastIndex(m => m.role !== 'system') : -1
        for(let i=0;i<formated.length;i++){
            if(formated[i].role === 'system'){
                formated[i].content = db.systemContentReplacement ? db.systemContentReplacement.replace('{{slot}}', formated[i].content) : `system: ${formated[i].content}`
                formated[i].role = db.systemRoleReplacement || 'user'
            }
        }
        // Multiple fallback instructions must not look like separate new speakers.
        // Keep native system roles, named examples and all earlier turns intact.
        if (last >= 0 && last + 2 < formated.length && !flags.includes(LLMFlags.requiresAlternateRole)) {
            const tail = formated.slice(last)
            if (tail.every(m => m.role === 'user' && !m.name && !m.cachePoint && !m.attr?.length &&
                !m.thoughts?.length && !m.multimodals?.length && !m.memo?.startsWith('NewChat'))) {
                formated[last].content = tail.map(m => m.content).join('\n')
                formated.length = last + 1
            }
        }
    }

    if(flags.includes(LLMFlags.requiresAlternateRole)){
        let newFormated:OpenAIChat[] = []
        for(let i=0;i<formated.length;i++){
            const m = formated[i]
            if(newFormated.length === 0){
                newFormated.push(m)
                continue
            }

            if(newFormated[newFormated.length-1].role === m.role){
            
                newFormated[newFormated.length-1].content += '\n' + m.content

                if(m.multimodals){
                    if(!newFormated[newFormated.length-1].multimodals){
                        newFormated[newFormated.length-1].multimodals = []
                    }
                    newFormated[newFormated.length-1].multimodals.push(...m.multimodals)
                }

                if(m.thoughts){
                    if(!newFormated[newFormated.length-1].thoughts){
                        newFormated[newFormated.length-1].thoughts = []
                    }
                    newFormated[newFormated.length-1].thoughts.push(...m.thoughts)
                }

                if(m.cachePoint){
                    if(!newFormated[newFormated.length-1].cachePoint){
                        newFormated[newFormated.length-1].cachePoint = true
                    }
                }

                continue
            }
            else{
                newFormated.push(m)
            }
        }
        formated = newFormated
    }

    if(flags.includes(LLMFlags.mustStartWithUserInput)){
        if(formated.length === 0 || formated[0].role !== 'user'){
            formated.unshift({
                role: 'user',
                content: ' '
            })
        }
    }

    if(systemPrompt){
        formated.unshift(systemPrompt)
    }

    return formated
}

export function providerRoleFlags(preset: import('../../preset/types').ModelPreset) {
    const foldSystem = preset.profileSnapshot.adapterKind === 'openai-compatible' && preset.foldSystemPrompt === true
    const presetFlags: LLMFlags[] = []
    if (!foldSystem) presetFlags.push(LLMFlags.hasFullSystemPrompt)
    else if (preset.keepFirstSystemPrompt) presetFlags.push(LLMFlags.hasFirstSystemPrompt)
    if (preset.alternateRole) presetFlags.push(LLMFlags.requiresAlternateRole)
    if (preset.startWithUserInput) presetFlags.push(LLMFlags.mustStartWithUserInput)
    return presetFlags
}
