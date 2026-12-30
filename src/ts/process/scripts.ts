import { get } from "svelte/store";
import { CharEmotion, selectedCharID } from "../stores.svelte";
import { type character, type customscript, getDatabase, getCurrentCharacter, getCurrentChat } from "../storage/database.svelte";
import { downloadFile, loadAssetManifestItems } from "../globalApi.svelte";
import { alertError, notifySuccess } from "../alert";
import { language } from "src/lang";
import { selectSingleFile } from "../util";
import { assetRegex, type CbsConditions, risuChatParser as risuChatParserOrg, type simpleCharacterArgument } from "../parser/parser.svelte";
import { hydrateAssetListsForCbs } from "../parser/assetListHydration";
import { getModuleAssets, getModuleRegexScripts, getModules } from "./modules";
import { HypaProcesser } from "./memory/hypamemory";
import { runLuaEditTrigger } from "./scriptings";
import { pluginV2 } from "../plugins/plugins.svelte";
import { runTrigger } from "./triggers";

import { createCharacterScripts } from './characterScriptsCore';
export type { ScriptMode } from './characterScriptsCore';

export function exportRegex(s?:customscript[]){
    let db = getDatabase()
    const script = s ?? db.globalscript
    const data = Buffer.from(JSON.stringify({
        type: 'regex',
        data: script
    }), 'utf-8')
    downloadFile(`regexscript_export.json`,data)
    notifySuccess(language.successExport)
}

export async function importRegex(o?:customscript[]):Promise<customscript[]>{
    o = o ?? []
    const filedata = (await selectSingleFile(['json']))?.data
    if(!filedata){
        return o
    }
    let db = getDatabase()
    try {
        const imported= JSON.parse(Buffer.from(filedata).toString('utf-8'))
        if(imported.type === 'regex' && imported.data){
            const datas:customscript[] = imported.data
            const script = o
            for(const data of datas){
                script.push(data)
            }
            return o
        }
        else{
            alertError("File invaid or corrupted")
        }

    } catch (error) {
        alertError(error)
    }
    return o
}

let scriptsRuntime: ReturnType<typeof createCharacterScripts>;
function browserRuntime() {
return scriptsRuntime ??= createCharacterScripts({
    get CharEmotion() { return CharEmotion; },
    get selectedCharID() { return selectedCharID; },
    get getDatabase() { return getDatabase; },
    get getCurrentCharacter() { return getCurrentCharacter; },
    get getCurrentChat() { return getCurrentChat; },
    get loadAssetManifestItems() { return loadAssetManifestItems; },
    get risuChatParser() { return risuChatParserOrg; },
    get hydrateAssetListsForCbs() { return hydrateAssetListsForCbs; },
    get getModuleAssets() { return getModuleAssets; },
    get getModuleRegexScripts() { return getModuleRegexScripts; },
    get getModules() { return getModules; },
    get HypaProcesser() { return HypaProcesser; },
    get runLuaEditTrigger() { return runLuaEditTrigger; },
    get pluginV2() { return pluginV2; },
    get runTrigger() { return runTrigger; },
    clone: value => safeStructuredClone(value),
    log: (...args) => console.log(...args), warn: (...args) => console.warn(...args), reportError: (...args) => console.error(...args),
});
}
export function processScript(...args: Parameters<ReturnType<typeof createCharacterScripts>['processScript']>) { return browserRuntime().processScript(...args); }
export function processScriptFull(...args: Parameters<ReturnType<typeof createCharacterScripts>['processScriptFull']>) { return browserRuntime().processScriptFull(...args); }
export function resetScriptCache() { return browserRuntime().resetScriptCache(); }
export const risuChatParser = risuChatParserOrg;
