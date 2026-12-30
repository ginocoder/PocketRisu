// Chat bodies have their own save path. Replacing a body during hydration/SSE
// must not create a root save just because its reactive slot changed identity.
export function createCharacterMetadataWatcher() {
    let previous: string | undefined
    return (characters: any[], selected: number): boolean => {
        const character = characters?.[selected]
        const metadata = character ? Object.fromEntries(Object.entries(character).filter(([key]) => key !== 'chats')) : null
        const fingerprint = JSON.stringify({
            ids: characters.map(character => character?.chaId), selected,
            metadata,
            chats: character?.chats?.map(chat => ({ id: chat.id, name: chat.name, lastDate: chat.lastDate, folderId: chat.folderId })),
        })
        const changed = previous !== undefined && previous !== fingerprint
        previous = fingerprint
        return changed
    }
}
