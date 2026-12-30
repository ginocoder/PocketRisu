import { writable } from 'svelte/store'
export const visionProgress = writable(new Map<string, number>())
export function beginVisionObservation(key: string) {
    visionProgress.update(value => new Map(value).set(key, (value.get(key) || 0) + 1))
    let finished = false
    return () => {
        if (finished) return
        finished = true
        visionProgress.update(value => { const next = new Map(value); const remaining = (next.get(key) || 1) - 1; if (remaining) next.set(key, remaining); else next.delete(key); return next })
    }
}
