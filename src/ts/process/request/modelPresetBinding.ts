import { getDatabase } from 'src/ts/storage/database.svelte';
import { createModelBindings } from './modelPresetBindingCore';
export type { ResolvedBinding } from './modelPresetBindingCore';
export const { resolveChatModelBinding, classicModelIdFor, resolveClassicModelId, presetSupportsVision, resolvePresetMaxOutputTokens, resolveChatMaxResponseTokens, applyPromptPresetParams, buildModelPresetCredential } = createModelBindings(() => getDatabase());
