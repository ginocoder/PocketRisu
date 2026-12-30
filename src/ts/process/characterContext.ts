// Existing persona and character context helpers with explicit state.
import { get } from 'svelte/store';
export interface CharacterContextRuntime {
    getDatabase: typeof import('../storage/database.svelte').getDatabase;
    selectedCharID: typeof import('../stores.svelte').selectedCharID;
    createBlankChar: typeof import('../characters').createBlankChar;
}
export function createCharacterContext(runtime: CharacterContextRuntime) {
function checkPersonaBinded(){
    try {
        let db = runtime.getDatabase()
        const selectedChar = get(runtime.selectedCharID)
        const character = db.characters[selectedChar]
        const chat = character.chats[character.chatPage]
        if(!chat.bindedPersona){
            return null
        }
        const persona = db.personas.find(v => v.id === chat.bindedPersona)
        return persona 
    } catch (error) {
        return null
    }
}

function getUserName(){
    const bindedPersona = checkPersonaBinded()
    if(bindedPersona){
        return bindedPersona.name
    }
    const db = runtime.getDatabase()
    return db.username ?? 'User'
}

function getUserIcon(){
    const bindedPersona = checkPersonaBinded()
    if(bindedPersona){
        return bindedPersona.icon
    }
    const db = runtime.getDatabase()
    return db.userIcon ?? ''
}

function getPersonaPrompt(){
    const bindedPersona = checkPersonaBinded()
    if(bindedPersona){
        return bindedPersona.personaPrompt
    }
    const db = runtime.getDatabase()
    return db.personaPrompt ?? ''
}

function findCharacterbyId(id:string) {
    const db = runtime.getDatabase()
    for(const char of db.characters){
        if(char.chaId === id){
            return char
        }
    }
    let unknown =runtime.createBlankChar()
    unknown.name = 'Unknown Character'
    return unknown
}

// Speaker attribution needs a label, not a fabricated character card. Match the
// browser's missing-character label without invoking its blank-card UI factory.
function findCharacterNameById(id:string) {
    return runtime.getDatabase().characters.find(char => char.chaId === id)?.name ?? 'Unknown Character'
}

function getAuthorNoteDefaultText(){
    const db = runtime.getDatabase()
    const template = db.promptTemplate
    if(!template){
        return ''
    }

    for(const v of template){
        if(v.type === 'authornote'){
            return v.defaultText ?? ''
        }
    }
    return ''

}


return { checkPersonaBinded, getUserName, getUserIcon, getPersonaPrompt, findCharacterbyId, findCharacterNameById, getAuthorNoteDefaultText };
}
