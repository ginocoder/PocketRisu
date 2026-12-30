import { get } from 'svelte/store'
import { DBState, selectedCharID } from '../stores.svelte'
import { forageStorage } from '../globalApi.svelte'

async function report(action: 'touch' | 'begin' | 'end', generationId?: string, target?: { characterId: string; chatId: string }) {
    if (!forageStorage.realStorage) return
    const character = DBState.db.characters[get(selectedCharID)]
    const identity = target ?? { characterId: character?.chaId, chatId: character?.chats?.[character.chatPage]?.id }
    if (!identity.characterId || !identity.chatId) return
    await fetch('/api/chat-activity', { method: 'POST', headers: { 'content-type': 'application/json', 'risu-auth': await forageStorage.createAuth() }, body: JSON.stringify({ ...identity, action, generationId }) })
}
export async function beginBrowserGenerationActivity() {
    if (!forageStorage.realStorage) return () => {}
    const character = DBState.db.characters[get(selectedCharID)]
    const target = { characterId: character?.chaId, chatId: character?.chats?.[character.chatPage]?.id }
    const generationId = crypto.randomUUID()
    await report('begin', generationId, target).catch(() => {})
    const timer = setInterval(() => { void report('begin', generationId, target).catch(() => {}) }, 30_000)
    return () => { clearInterval(timer); void report('end', generationId, target).catch(() => {}) }
}
export function initChatActivity() {
    let previous = 0
    const onGesture = () => {
        if (Date.now() - previous < 5000) return
        previous = Date.now()
        void report('touch').catch(() => {})
    }
    window.addEventListener('keydown', onGesture, { passive: true })
    window.addEventListener('pointerdown', onGesture, { passive: true })
}
