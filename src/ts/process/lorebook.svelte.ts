import { get } from "svelte/store";
import { getChatVar, setChatVar } from '../parser/chatVar.svelte';
import {selectedCharID} from '../stores.svelte'
import { type Message, type loreBook } from "../storage/database.svelte";
import { DBState } from '../stores.svelte';
import { tokenize } from "../tokenizer";
import { risuChatParser } from "../parser/parser.svelte";
import { findCharacterbyId, pickHashRand, selectSingleFile } from "../util";
import { alertError, notifySuccess } from "../alert";
import { language } from "../../lang";
import { downloadFile } from "../globalApi.svelte";
import { getModuleLorebooks } from "./modules";
import { CCardLib } from "@risuai/ccardlib";
import { v4 } from "uuid";

export function addLorebook(type:number) {
    const selectedID = get(selectedCharID)
    // -1 = settings-page global lorebook; it must not touch characters[selectedID]
    // (selectedID can be -1 on the settings screen).
    if(type === -1){
        const globalData = DBState.db.loreBook[DBState.db.loreBookPage].data
        globalData.push({
            key: '',
            comment: `New Lore ${globalData.length + 1}`,
            content: '',
            mode: 'normal',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false
        })
        return
    }
    if(type === 0){
        DBState.db.characters[selectedID].globalLore.push({
            key: '',
            comment: `New Lore ${DBState.db.characters[selectedID].globalLore.length + 1}`,
            content: '',
            mode: 'normal',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false
        })
    }
    else{
        const page = DBState.db.characters[selectedID].chatPage
        DBState.db.characters[selectedID].chats[page].localLore.push({
            key: '',
            comment: `New Lore ${DBState.db.characters[selectedID].chats[page].localLore.length + 1}`,
            content: '',
            mode: 'normal',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false
        })
    }
}

export function addLorebookFolder(type:number) {
    const selectedID = get(selectedCharID)
    const id = v4()
    // -1 = settings-page global lorebook (see addLorebook).
    if(type === -1){
        DBState.db.loreBook[DBState.db.loreBookPage].data.push({
            key: '\uf000folder:' + id,
            comment: `New Folder`,
            content: '',
            mode: 'folder',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        })
        return
    }
    if(type === 0){
        DBState.db.characters[selectedID].globalLore.push({
            key: '\uf000folder:' + id,
            comment: `New Folder`,
            content: '',
            mode: 'folder',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        })
    }
    else{
        const page = DBState.db.characters[selectedID].chatPage
        DBState.db.characters[selectedID].chats[page].localLore.push({
            key: '\uf000folder:' + id,
            comment: `New Folder`,
            content: '',
            mode: 'folder',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        })
    }
}

import { createLorebookRuntime } from './lorebookCore';
let loreRuntime: ReturnType<typeof createLorebookRuntime>;
export function loadLoreBookV3Prompt() {
    loreRuntime ??= createLorebookRuntime({
        get getChatVar() { return getChatVar; },
        get setChatVar() { return setChatVar; },
        get DBState() { return DBState; },
        get selectedCharID() { return selectedCharID; },
        get tokenize() { return tokenize; },
        get risuChatParser() { return risuChatParser; },
        get findCharacterbyId() { return findCharacterbyId; },
        get pickHashRand() { return pickHashRand; },
        get getModuleLorebooks() { return getModuleLorebooks; },
        clone: value => safeStructuredClone(value), log: (...args) => console.log(...args),
    });
    return loreRuntime.loadLoreBookV3Prompt();
}

export async function importLoreBook(mode:'global'|'local'|'sglobal'){
    const selectedID = get(selectedCharID)
    // Capture the import target as object references before the file dialog
    // opens. The dialog can stay open indefinitely while the user switches
    // character/chat/page, so the target is re-validated by identity after the
    // await instead of trusting indexes captured beforehand. ($state proxies
    // are cached per object, so identity comparisons against re-reads hold.)
    const character = mode === 'sglobal' ? null : DBState.db.characters[selectedID]
    const chat = mode === 'local' ? character?.chats[character.chatPage] : null
    const globalPage = mode === 'sglobal' ? DBState.db.loreBook[DBState.db.loreBookPage] : null

    if(mode === 'sglobal' ? !globalPage : !character){
        return
    }
    if(mode === 'local' && !chat){
        return
    }

    const lorebook = (await selectSingleFile(['json', 'lorebook']))?.data
    if(!lorebook){
        return
    }

    try {
        const targetStillExists =
            mode === 'sglobal' ? DBState.db.loreBook.includes(globalPage) :
            mode === 'global' ? DBState.db.characters.includes(character) :
            DBState.db.characters.includes(character) && character.chats.includes(chat)
        if(!targetStillExists){
            alertError('The import target was removed while the file dialog was open. Please try again.')
            return
        }
        const lore =
            mode === 'sglobal' ? globalPage.data :
            mode === 'global' ? character.globalLore :
            (chat.localLore ??= [])

        const importedlore = JSON.parse(Buffer.from(lorebook).toString('utf-8'))
        if(importedlore.type === 'risu' && importedlore.data){
            const datas:loreBook[] = importedlore.data
            for(const data of datas){
                lore.push(data)
            }
        }
        else if(importedlore.entries){
            const entries:{[key:string]:CCLorebook} = importedlore.entries
            lore.push(...convertExternalLorebook(entries))
        }
    } catch (error) {
        alertError(error)
    }
}

export interface CCLorebook{
    key:string[]
    comment:string
    content:string
    order:number
    constant:boolean,
    name:string,
    keywords:string[],
    priority:number
    entry:string
    secondary_keys:string[]
    selective:boolean
    forceActivation:boolean
    keys:string[]
    displayName:string
    text:string
    contextConfig?: {
        budgetPriority:number
        prefix:string
        suffix:string
    }
}

export function convertExternalLorebook(entries:{[key:string]:CCLorebook}){
    let lore:loreBook[] = []
    for(const key in entries){
        const currentLore = entries[key]
        lore.push({
            key: currentLore.key ? currentLore.key.join(', ') :
                currentLore.keys ? currentLore.keys.join(', ') :
                currentLore.keywords ? currentLore.keywords.join(', ') : '',
            insertorder: currentLore.order ?? currentLore.priority ?? currentLore?.contextConfig?.budgetPriority ?? 0,
            comment: currentLore.comment || currentLore.name || currentLore.displayName || '',
            content: currentLore.content || currentLore.entry || currentLore.text || '',
            mode: "normal",
            alwaysActive: currentLore.constant ?? currentLore.forceActivation ?? false,
            secondkey: currentLore.secondary_keys ? currentLore.secondary_keys.join(', ') : "",
            selective: currentLore.selective ?? false
        })
    }
    return lore
}

export async function exportLoreBook(mode:'global'|'local'|'sglobal'){
    try {
        const selectedID = get(selectedCharID)
        // sglobal reads the global lorebook page — it must not touch
        // characters[selectedID] (selectedID can be -1, and chats[-1] crashes).
        const lore =
            mode === 'sglobal' ? DBState.db.loreBook[DBState.db.loreBookPage].data :
            mode === 'global' ? DBState.db.characters[selectedID].globalLore :
            DBState.db.characters[selectedID].chats[DBState.db.characters[selectedID].chatPage].localLore
        const stringl = Buffer.from(JSON.stringify({
            type: 'risu',
            ver: 1,
            data: lore
        }), 'utf-8')

        await downloadFile(`lorebook_export.json`, stringl)

        notifySuccess(language.successExport)
    } catch (error) {
        alertError(error)
    }
}
