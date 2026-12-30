import { globalFetch } from "src/ts/globalApi.svelte";
import { runEmbedding } from "../transformers";
import { appendLastPath } from "src/ts/util";
import { getDatabase } from "src/ts/storage/database.svelte";
import { makeHashedStorageKey, readPersistentJson, readPersistentJsonMany, writePersistentJson } from "src/ts/storage/persistentKv";
import { isContextModel, getContextProvider } from "./contextualEmbedding";
import { isLocalNetworkUrl } from "src/ts/network/localNetwork";

import { createHypaEmbedding } from './hypaEmbeddingCore';
export { localModels, truncateErrorBody, similarity, contextHash } from './hypaEmbeddingCore';
export type { HypaModel, VectorArray, memoryVector } from './hypaEmbeddingCore';

const embeddingRuntime = createHypaEmbedding({
    get globalFetch() { return globalFetch; },
    get runEmbedding() { return runEmbedding; },
    get appendLastPath() { return appendLastPath; },
    get getDatabase() { return getDatabase; },
    get makeHashedStorageKey() { return makeHashedStorageKey; },
    get readPersistentJson() { return readPersistentJson; },
    get readPersistentJsonMany() { return readPersistentJsonMany; },
    get writePersistentJson() { return writePersistentJson; },
    get isContextModel() { return isContextModel; },
    get getContextProvider() { return getContextProvider; },
});
export const { HypaProcesser, hypaVectorCache, getPersistedHypaVector, getPersistedHypaVectors, setPersistedHypaVector } = embeddingRuntime;
export type HypaProcesser = InstanceType<typeof HypaProcesser>;
