import { getDatabase } from 'src/ts/storage/database.svelte';
import { createRequestParameters } from './parameterCore';
export type { LLMParameter, ModelModeExtended } from './parameterCore';
export const { setObjectValue, getAdditionalParameters, applyAdditionalParameters, collectStreamingText, applyParameters } = createRequestParameters(() => getDatabase());
