import { type memoryVector, HypaProcesser, similarity, contextHash, getPersistedHypaVector, setPersistedHypaVector } from "./hypamemory";
import { isContextModel, getContextProvider } from "./contextualEmbedding";
import {
    createContextualChunkCacheKey,
    mapContextualChunkEmbeddings,
} from "./contextualEmbeddingCache";
import { TaskRateLimiter } from "./taskRateLimiter";
import {
    type EmbeddingText,
    type EmbeddingResult,
    HypaProcessorV2,
} from "./hypamemoryv2";
import { type DisplayMode as ModalDisplayMode } from "src/lib/Others/HypaV3Modal/types";
import { parseChatML } from "src/ts/parser/chatML";
import {
    type Chat,
    type character,
    getDatabase,
    getCurrentCharacter,
    getCurrentChat,
} from "src/ts/storage/database.svelte";
import { type OpenAIChat } from "../index.svelte";
import { requestChatData } from "../request/request";
import { resolveChatMaxResponseTokens, resolveClassicModelId } from "../request/modelPresetBinding";
import { isLocalNetworkUrl } from "src/ts/network/localNetwork";
import { chatCompletion, unloadEngine } from "../webllm";
import { hypaV3ProgressStore } from "src/ts/stores.svelte";
import { type ChatTokenizer } from "src/ts/tokenizer";
import { inlayTokenRegex } from "src/ts/util/inlayTokens";

export { createHypaV3Preset, type HypaV3Preset, type HypaV3Settings } from "./hypav3Preset";
import { type HypaV3Preset, type HypaV3Settings } from "./hypav3Preset";
import { getActiveHypaV3Preset } from "./memoryPresets";

import { createHypaV3 } from './hypav3Core';
export type { SerializableHypaV3Data, SerializableSummary, HypaV3Result, HypaV3ChatPreparer } from './hypav3Core';

let browserHypaV3: ReturnType<typeof createHypaV3>;
function browserRuntime() {
return browserHypaV3 ??= createHypaV3({
    random: () => Math.random(),
    log: (...args) => console.log(...args),
    HypaProcesser,
    similarity,
    contextHash,
    getPersistedHypaVector,
    setPersistedHypaVector,
    isContextModel,
    getContextProvider,
    HypaProcessorV2,
    parseChatML,
    getDatabase,
    getCurrentCharacter,
    getCurrentChat,
    requestChatData,
    resolveChatMaxResponseTokens,
    resolveClassicModelId,
    chatCompletion,
    unloadEngine,
    hypaV3ProgressStore
});
}
export function hypaMemoryV3(...args: Parameters<ReturnType<typeof createHypaV3>['hypaMemoryV3']>) {
    return browserRuntime().hypaMemoryV3(...args);
}
export function summarize(...args: Parameters<ReturnType<typeof createHypaV3>['summarize']>) {
    return browserRuntime().summarize(...args);
}
export function getCurrentHypaV3Preset() {
    return browserRuntime().getCurrentHypaV3Preset();
}
