import type { ChangeBatch } from './types'

interface RemoteChat { chat: any; accept: () => void }
interface ReconcileRuntime {
    characters: () => any[]
    clean: () => boolean
    fetchRemote: (characterId: string, index: number, chatId: string) => Promise<RemoteChat | null>
    apply: (character: any, index: number, chat: any) => Promise<void>
}

export function createChatReconciler(runtime: ReconcileRuntime) {
    return async (batch: ChangeBatch): Promise<boolean> => {
        if (!batch.reset && batch.changes.length === 0) return true
        if (!runtime.clean()) return false
        const targets = batch.reset
            ? runtime.characters().flatMap(character => (character.chats ?? []).filter(chat => chat && !chat._placeholder).map(chat => ({ characterId: character.chaId, chatId: chat.id })))
            : batch.changes.filter(change => change.kind === 'chat')
        const unique = new Map(targets.map(target => [JSON.stringify([target.characterId, target.chatId]), target]))
        for (const target of unique.values()) {
            const character = runtime.characters().find(character => character.chaId === target.characterId)
            const index = character?.chats.findIndex(chat => chat.id === target.chatId) ?? -1
            if (index < 0 || character.chats[index]._placeholder) continue
            const before = character.chats[index]
            const remote = await runtime.fetchRemote(target.characterId, index, target.chatId)
            // The network wait can overlap a local keystroke, selection change,
            // or generation. Never advance the write revision for an unapplied read.
            if (!runtime.clean() || character.chats[index] !== before) return false
            if (!remote) continue
            const next = { ...remote.chat }
            // Stub metadata belongs to the root sync protocol. Keep that view
            // until a root rebase; refreshing the body must not create a save loop.
            for (const field of ['id', 'name', 'lastDate', 'folderId', 'modules']) {
                if (field in before) next[field] = before[field]
                else delete next[field]
            }
            next.isStreaming = false
            next.activeStreamingDisplayOptimizationMode = undefined
            await runtime.apply(character, index, next)
            remote.accept()
        }
        return true
    }
}
