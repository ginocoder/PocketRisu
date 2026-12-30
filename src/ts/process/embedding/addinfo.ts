import { getDatabase, type Chat, type character } from "src/ts/storage/database.svelte";
import { HypaProcesser } from '../memory/hypamemory'
import { getUserName } from "src/ts/util";

import { createAdditionalInformation } from './addinfoCore';
export const { additionalInformations } = createAdditionalInformation(HypaProcesser, () => getDatabase(), () => getUserName());
