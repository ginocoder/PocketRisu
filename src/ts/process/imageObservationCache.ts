export interface ImageCacheDiagnostic { session: string; turn: number; entries: number; reason: 'hit' | 'first-seen' | 'config-changed' | 'data-changed' | 'evicted' }
// Session-only descriptions keyed by exact image-data hash and an authenticated
// opaque server/config version. No image data, chat mutations or persistent copy.
export function createImageObservationCache(version: () => Promise<string>, maxEntries = 128, maxCharacters = 1_000_000) {
    const cache = new Map<string, string>()
    let characters = 0
    const session = crypto.randomUUID().slice(0, 8)
    let turns = 0
    const seen = new Map<string, { version: string; hash: string }>()
    return {
        clear() { cache.clear(); characters = 0 },
        beginTurn(report?: (diagnostic: ImageCacheDiagnostic) => void) {
            const turn = ++turns
            let revision: Promise<string> | undefined
            const pending = new Map<string, Promise<string | undefined>>()
            return async (data: string, load: () => Promise<string | undefined>, identity?: string) => {
                revision ??= version()
                // Hash the complete data URI: changing bytes or MIME invalidates
                // reuse. Alternate encodings may miss, but cannot alias by UUID.
                const [v, bytes] = await Promise.all([revision, crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))])
                const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
                const key = v + ':' + hash
                const existing = cache.get(key)
                const prior = seen.get(identity ?? hash)
                const reason: ImageCacheDiagnostic['reason'] = existing !== undefined ? 'hit' : !prior ? 'first-seen'
                    : prior.version !== v ? 'config-changed' : prior.hash !== hash ? 'data-changed' : 'evicted'
                seen.delete(identity ?? hash); seen.set(identity ?? hash, {version: v, hash})
                while (seen.size > maxEntries) seen.delete(seen.keys().next().value!)
                const publish = () => { try { report?.({session, turn, entries: cache.size, reason}) } catch {} }
                if (existing !== undefined) { cache.delete(key); cache.set(key, existing); publish(); return existing }
                if (pending.has(key)) return pending.get(key)!
                const request = (async () => {
                    const observation = await load()
                    if (observation?.trim() && observation.length <= maxCharacters) {
                        characters -= cache.get(key)?.length ?? 0
                        cache.set(key, observation); characters += observation.length
                        while (cache.size > maxEntries || characters > maxCharacters) {
                            const oldest = cache.keys().next().value!
                            characters -= cache.get(oldest)!.length; cache.delete(oldest)
                        }
                    }
                    publish()
                    return observation
                })()
                pending.set(key, request)
                try { return await request } finally { pending.delete(key) }
            }
        },
    }
}
