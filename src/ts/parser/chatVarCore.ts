import { get } from 'svelte/store';
import type { Chat } from '../storage/database.svelte';
export function createChatVariables(runtime: { DBState: typeof import('../stores.svelte').DBState; selectedCharID: typeof import('../stores.svelte').selectedCharID; parseKeyValue: typeof import('../util').parseKeyValue }) {
function getChatVar(key:string): string {
    const selectedChar = get(runtime.selectedCharID)
    const char = runtime.DBState.db.characters[selectedChar]
    if(!char){
        return 'null'
    }
    return getChatVarOf(char.chats[char.chatPage], key, char.defaultVariables)
}

/** getChatVar for a given chat instead of the open one. */
function getChatVarOf(chat:Chat, key:string, defaultVariables?:string): string {
    chat.scriptstate ??= {}
    const state = (chat.scriptstate['$' + key])
    if(state === undefined || state === null){
        const defaults = runtime.parseKeyValue(defaultVariables).concat(runtime.parseKeyValue(runtime.DBState.db.templateDefaultVariables))
        const findResult = defaults.find((f) => {
            return f[0] === key
        })
        if(findResult){
            return findResult[1]
        }
        return 'null'
    }
    return state.toString()
}

function setChatVar(key:string, value:string): boolean {
    const selectedChar = get(runtime.selectedCharID)
    return setChatVarOf(runtime.DBState.db.characters[selectedChar].chats[runtime.DBState.db.characters[selectedChar].chatPage], key, value)
}

/** setChatVar for a given chat instead of the open one. */
function setChatVarOf(chat:Chat, key:string, value:string): boolean {
    chat.scriptstate ??= {}

    const stateKey = '$' + key
    if(chat.scriptstate[stateKey] === value){
        return false
    }

    chat.scriptstate[stateKey] = value
    return true
}

function getGlobalChatVar(key:string): string {
    return runtime.DBState.db.globalChatVariables[key] ?? 'null'
}

return { getChatVar, getChatVarOf, setChatVar, setChatVarOf, getGlobalChatVar };
}
