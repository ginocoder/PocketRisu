import { type HypaModel, localModels, getPersistedHypaVector, setPersistedHypaVector, contextHash, truncateErrorBody } from "./hypamemory";
import { isContextModel, getContextProvider } from "./contextualEmbedding";
import { TaskRateLimiter, TaskCanceledError } from "./taskRateLimiter";
import { runEmbedding } from "../transformers";
import { globalFetch } from "src/ts/globalApi.svelte";
import { getDatabase } from "src/ts/storage/database.svelte";
import { appendLastPath } from "src/ts/util";
import { isMobile } from "src/ts/platform";

import { createHypaEmbeddingV2 } from './hypaEmbeddingV2Core';
export type { HypaProcessorV2Options, EmbeddingText, EmbeddingResult } from './hypaEmbeddingV2Core';
const runtime = createHypaEmbeddingV2({
    log: (...args) => console.debug(...args),
    get getPersistedHypaVector() { return getPersistedHypaVector; },
    get setPersistedHypaVector() { return setPersistedHypaVector; },
    get isContextModel() { return isContextModel; },
    get getContextProvider() { return getContextProvider; },
    get runEmbedding() { return runEmbedding; },
    get globalFetch() { return globalFetch; },
    get getDatabase() { return getDatabase; },
    get appendLastPath() { return appendLastPath; },
    localCapabilities: () => ({ gpu: 'gpu' in navigator, cpuCores: navigator.hardwareConcurrency || 4, mobile: isMobile }),
});
export const HypaProcessorV2 = runtime.HypaProcessorV2;
export type HypaProcessorV2<T> = InstanceType<typeof HypaProcessorV2<T>>;
