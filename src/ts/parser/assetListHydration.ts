import { loadAssetManifestItems } from '../globalApi.svelte';
import { getModules } from '../process/modules';
import { createAssetListHydration } from './assetListCbsCore';
export { serializeForCbsScan, mentionsAssetListCbs } from './assetListCbsCore';
export const { hydrateAssetListsForCbs } = createAssetListHydration({ get getModules() { return getModules; }, get loadAssetManifestItems() { return loadAssetManifestItems; }, warn: (...args) => console.warn(...args) });
