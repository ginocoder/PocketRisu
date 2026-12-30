import { createImageObservationCache } from './imageObservationCache';
import { recordPipelineDiagnostic } from './requestDiagnostics';
import { beginVisionObservation } from './visionProgress';
import { beginBrowserGenerationActivity } from '../sync/chatActivity';
import { get } from "svelte/store";
import { type character, type MessageGenerationInfo, type Chat, type MessagePresetInfo, changeToPreset, setCurrentChat, type Message, normalizeChat, type StreamingDisplayOptimizationMode } from "../storage/database.svelte";
import { DBState } from '../stores.svelte';
import { CharEmotion, selectedCharID } from "../stores.svelte";
import { ChatTokenizer, tokenize, tokenizeNum } from "../tokenizer";
import { language } from "../../lang";
import { alertError, notifyError } from "../alert";
import { parseChatML } from "../parser/chatML";
import { loadLoreBookV3Prompt } from "./lorebook.svelte";
import { findCharacterbyId, getAuthorNoteDefaultText, getPersonaPrompt, getUserName, isLastCharPunctuation, trimUntilPunctuation, parseToggleSyntax, prebuiltAssetCommand } from "../util";
import { requestChatData } from "./request/request";
import { stableDiff } from "./stableDiff";
import { processScript, processScriptFull, risuChatParser } from "./scripts";
import { exampleMessage } from "./exampleMessages";
import { sayTTS } from "./tts";
import { v4 } from "uuid";
import { runTrigger } from "./triggers";
import { HypaProcesser } from "./memory/hypamemory";
import { additionalInformations } from "./embedding/addinfo";
import { getInlayAsset } from "./files/inlays";
import { getGenerationModelString } from "./models/modelString";
import { runInlayScreen } from "./inlayScreen";
import { runImageEmbedding } from "./transformers";
import { runLuaEditTrigger } from "./scriptings";
import { getModelInfo, LLMFlags } from "../model/modellist";
import { resolveChatModelBinding, resolveClassicModelId, resolvePresetMaxOutputTokens, presetSupportsVision } from "./request/modelPresetBinding";
import { hypaMemoryV3 } from "./memory/hypav3";
import { getActiveHypaV3Preset } from "./memory/memoryPresets"
import { resolveModelPresetContextBudget } from "./request/contextBudget"
import { getModuleAssets, getModuleLorebooks, getModules, getModuleToggles, getModuleTriggers } from "./modules";
import { hydrateAssetListsForCbs, serializeForCbsScan } from "../parser/assetListHydration";
import { forageStorage, readImage, resolvePrioritizedAssetManifestNames } from "../globalApi.svelte";
import { pluginV2 } from "../plugins/plugins.svelte";
import { abortGeneration, chatGenKey, chatProcessStage, endGeneration, isChatGenerating, onDatabaseRebased, registerAbort, setGenerationStage, startGeneration } from "./generationState";
import { clearPendingSend, registerPendingSend } from "./request/pendingSends";

import { createCharacterPipeline } from './characterPipelineCore';
export type { OpenAIChat, MultiModal, requestTokenPart } from './characterPipelineCore';
import type { OpenAIChat, requestTokenPart } from './characterPipelineCore';
export { doingChat, chatProcessStage } from './generationState';
export let requestTokenParts: { [key: string]: requestTokenPart[] } = {};
export let previewFormated: OpenAIChat[] = [];
export let previewBody = '';
let termuxNotifyUnavailable = false;
async function notifyBrowser(result: string, characterName: string, elapsedMs: number) {
    let termuxNotified = false;
    if (!termuxNotifyUnavailable) {
        try {
            const response = await fetch('/api/termux-notify', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'risu-auth': await forageStorage.createAuth() },
                body: JSON.stringify({ elapsedMs, character: characterName }),
            });
            if (response.status === 403 || response.status === 503) termuxNotifyUnavailable = true;
            termuxNotified = response.ok;
        } catch {}
    }
    if (termuxNotified) return;
    try {
        const permission = await Notification.requestPermission();
        if (permission === 'granted') {
            const notification = new Notification('Risuai', { body: result });
            notification.onclick = () => window.focus();
        }
    } catch {}
}
const imageObservationCache = createImageObservationCache(async () => {
    const response = await fetch('/api/image-observations/cache-version', {
        cache: 'no-store', signal: AbortSignal.timeout(15000), headers: { 'risu-auth': await forageStorage.createAuth() },
    });
    const result = await response.json();
    if (!response.ok || typeof result.version !== 'string' || !result.version) throw Error('VISION_CACHE_VERSION_UNAVAILABLE');
    return result.version;
});
let browserPipeline: ReturnType<typeof createCharacterPipeline>;
function browserRuntime() {
    return browserPipeline ??= createCharacterPipeline({
        get changeToPreset() { return changeToPreset; },
        get setCurrentChat() { return setCurrentChat; },
        get normalizeChat() { return normalizeChat; },
        get DBState() { return DBState; },
        get CharEmotion() { return CharEmotion; },
        get selectedCharID() { return selectedCharID; },
        get ChatTokenizer() { return ChatTokenizer; },
        get tokenize() { return tokenize; },
        get tokenizeNum() { return tokenizeNum; },
        get language() { return language; },
        get alertError() { return alertError; },
        get notifyError() { return notifyError; },
        get parseChatML() { return parseChatML; },
        get loadLoreBookV3Prompt() { return loadLoreBookV3Prompt; },
        get findCharacterbyId() { return findCharacterbyId; },
        get getAuthorNoteDefaultText() { return getAuthorNoteDefaultText; },
        get getPersonaPrompt() { return getPersonaPrompt; },
        get getUserName() { return getUserName; },
        get isLastCharPunctuation() { return isLastCharPunctuation; },
        get trimUntilPunctuation() { return trimUntilPunctuation; },
        get parseToggleSyntax() { return parseToggleSyntax; },
        get prebuiltAssetCommand() { return prebuiltAssetCommand; },
        get requestChatData() { return requestChatData; },
        get stableDiff() { return stableDiff; },
        get processScript() { return processScript; },
        get processScriptFull() { return processScriptFull; },
        get risuChatParser() { return risuChatParser; },
        get exampleMessage() { return exampleMessage; },
        get sayTTS() { return sayTTS; },
        get v4() { return v4; },
        get runTrigger() { return runTrigger; },
        get HypaProcesser() { return HypaProcesser; },
        get additionalInformations() { return additionalInformations; },
        get getInlayAsset() { return getInlayAsset; },
        get getGenerationModelString() { return getGenerationModelString; },
        get runInlayScreen() { return runInlayScreen; },
        get runImageEmbedding() { return runImageEmbedding; },
        get runLuaEditTrigger() { return runLuaEditTrigger; },
        get getModelInfo() { return getModelInfo; },
        get LLMFlags() { return LLMFlags; },
        get resolveChatModelBinding() { return resolveChatModelBinding; },
        get resolveClassicModelId() { return resolveClassicModelId; },
        get resolvePresetMaxOutputTokens() { return resolvePresetMaxOutputTokens; },
        get presetSupportsVision() { return presetSupportsVision; },
        get hypaMemoryV3() { return hypaMemoryV3; },
        get getActiveHypaV3Preset() { return getActiveHypaV3Preset; },
        get resolveModelPresetContextBudget() { return resolveModelPresetContextBudget; },
        get getModuleAssets() { return getModuleAssets; },
        get getModuleLorebooks() { return getModuleLorebooks; },
        get getModules() { return getModules; },
        get getModuleToggles() { return getModuleToggles; },
        get getModuleTriggers() { return getModuleTriggers; },
        get hydrateAssetListsForCbs() { return hydrateAssetListsForCbs; },
        get serializeForCbsScan() { return serializeForCbsScan; },
        get forageStorage() { return forageStorage; },
        get readImage() { return readImage; },
        get resolvePrioritizedAssetManifestNames() { return resolvePrioritizedAssetManifestNames; },
        get pluginV2() { return pluginV2; },
        get abortGeneration() { return abortGeneration; },
        get chatGenKey() { return chatGenKey; },
        get chatProcessStage() { return chatProcessStage; },
        get endGeneration() { return endGeneration; },
        get isChatGenerating() { return isChatGenerating; },
        get onDatabaseRebased() { return onDatabaseRebased; },
        get registerAbort() { return registerAbort; },
        get setGenerationStage() { return setGenerationStage; },
        get startGeneration() { return startGeneration; },
        get clearPendingSend() { return clearPendingSend; },
        get registerPendingSend() { return registerPendingSend; },
        diagnose: recordPipelineDiagnostic,
        now: () => Date.now(), random: () => Math.random(),
        clone: value => safeStructuredClone(value),
        snapshot: value => $state.snapshot(value) as typeof value,
        log: (...args) => console.log(...args), reportError: (...args) => console.error(...args),
        notify: notifyBrowser,
        createImageObserver: report => {
            const observe = imageObservationCache.beginTurn(value => report({type: 'image-cache', value}));
            return (data, onWork, identity) => observe(data, async () => {
                onWork();
                const character = DBState.db.characters[get(selectedCharID)];
                const finishObservation = beginVisionObservation(JSON.stringify([character?.chaId, character?.chats[character.chatPage]?.id]));
                try {
                const response = await fetch('/api/image-observations', {
                    method: 'POST', headers: { 'content-type': 'application/json', 'risu-auth': await forageStorage.createAuth() },
                    body: JSON.stringify({ data }),
            });
            const result = await response.json().catch(() => ({}));
            if (response.ok && typeof result.observation === 'string' && result.observation.trim()) return result.observation;
            const message = result.code === 'VISION_DISABLED'
                ? 'Auxiliary vision is not configured in this server process. Set POCKETRISU_VISION_ENDPOINT and POCKETRISU_VISION_MODEL before starting it.'
                : 'Auxiliary vision failed (' + (result.code || response.status) + ').';
            notifyError(message + ' Image processing stopped; no fallback caption was used.', { source: 'vision' });
            const details = ['providerCode', 'providerType', 'retryAfter', 'imageReason'].flatMap(key => {
                const value = result[key];
                return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(value) ? [key + '=' + value] : [];
            }).join(', ');
            const error = new Error(message + (details ? ' ' + details + '.' : '') + ' No fallback caption was used.');
            error.name = 'VISION_OBSERVER_FAILED';
            throw error;
            } finally { finishObservation(); }
            }, identity);
        },
    });
}
export async function sendChat(...args: Parameters<ReturnType<typeof createCharacterPipeline>['sendChat']>) {
    const stopActivity = await beginBrowserGenerationActivity();
    const pipeline = browserRuntime();
    requestTokenParts = pipeline.requestTokenParts;
    try { return await pipeline.sendChat(...args); }
    finally { stopActivity(); previewFormated = pipeline.previewFormated; previewBody = pipeline.previewBody; }
}
