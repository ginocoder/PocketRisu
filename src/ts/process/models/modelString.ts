import { getDatabase, getCurrentChat } from "src/ts/storage/database.svelte";
import { resolveChatModelBinding, classicModelIdFor } from "src/ts/process/request/modelPresetBinding";

import { createModelLabel } from './modelStringCore';
export const { getGenerationModelString } = createModelLabel(() => getDatabase(), () => getCurrentChat(), (...args) => resolveChatModelBinding(...args), (...args) => classicModelIdFor(...args));
