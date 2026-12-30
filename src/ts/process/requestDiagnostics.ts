import type { ImageCacheDiagnostic } from './imageObservationCache'
import { writable } from 'svelte/store'
import { requestStatuses, type RequestPhase } from '../status/requestStatus'

// Browser-local, bounded telemetry. Never copy request bodies, URLs, labels,
// response/reasoning text, provider error strings or credentials into this store.
export const diagnosticStages = {
    preparing: ['Preparing chat', 'Loading character settings, assets and prompt instructions.'],
    lore: ['Selecting lore', 'Evaluating lorebook entries and their prompt positions.'],
    history: ['Processing history', 'Applying input scripts, attachments and token counting.'],
    vision: ['Describing image', 'Waiting for an image observation (cache lookup or auxiliary vision).'],
    memory: ['Processing HypaMemory', 'Retrieving memories; summarization or embeddings may require extra requests.'],
    assembling: ['Assembling request', 'Applying context limits, prompt order and request scripts.'],
    request: ['Waiting for response', 'Preparing or running the model request, including any configured retries. Provider queue and inference progress are not exposed.'],
    streaming: ['Receiving response', 'The response stream is open. Waiting for or processing streamed updates.'],
    output: ['Processing reply', 'Applying output regex, triggers and updating the chat message.'],
    extras: ['Finishing extras', 'Running configured emotion, speech or image-generation processing.'],
} as const
export type DiagnosticStage = keyof typeof diagnosticStages
export type DiagnosticOutcome = 'completed' | 'failed' | 'stopped' | 'preview'
export type PipelineDiagnosticEvent =
    | { type: 'context'; value: import('./contextAssembly').ContextInspection }
    | { type: 'start' }
    | { type: 'stage'; stage: DiagnosticStage }
    | { type: 'budget'; inputTokens: number; outputTokens: number; maxContext: number }
    | { type: 'chunk'; characters: number }
    | { type: 'image-cache'; value: ImageCacheDiagnostic }
    | { type: 'image'; reused: boolean }
    | { type: 'stop-requested' }
    | { type: 'finish'; outcome: DiagnosticOutcome }

export interface RequestDiagnostic {
    generationId: string
    startedAt: number
    startedTick: number
    endedTick?: number
    outcome?: DiagnosticOutcome
    stopRequested?: boolean
    stages: { stage: DiagnosticStage; tick: number; endedTick?: number }[]
    omittedStages: number
    chunks: number
    characters: number
    imageCache?: ImageCacheDiagnostic
    imageCacheReasons?: Partial<Record<ImageCacheDiagnostic['reason'], number>>
    imagesReused?: number
    imagesRequested?: number
    attempts: number
    network: { boundary: 'headers' | 'body'; tick: number; endedTick?: number; status?: number; failed?: boolean }[]
    firstChunkTick?: number
    lastChunkTick?: number
    context?: import('./contextAssembly').ContextInspection
    budget?: { inputTokens: number; outputTokens: number; maxContext: number }
    transport?: {
        phase: RequestPhase; thinkingTokens: number; responseTokens: number
        tokPerSec: number; retryAttempt: number
    }
}
export const requestDiagnostics = writable(new Map<string, RequestDiagnostic>())
export const MAX_DIAGNOSTIC_CHATS = 20
export const MAX_DIAGNOSTIC_STAGES = 64
const count = (n: number) => Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0

export function recordPipelineDiagnostic(chatKey: string, generationId: string, event: PipelineDiagnosticEvent): void {
    const tick = performance.now()
    requestDiagnostics.update(previous => {
        const next = new Map(previous)
        if (event.type === 'start') {
            next.delete(chatKey)
            next.set(chatKey, { generationId, startedAt: Date.now(), startedTick: tick,
                stages: [{ stage: 'preparing', tick }], omittedStages: 0, chunks: 0, characters: 0, attempts: 0, network: [] })
            // Evict completed records first; normal UI permits one live send.
            while (next.size > MAX_DIAGNOSTIC_CHATS) {
                const key = [...next].find(([, value]) => value.outcome)?.[0] ?? next.keys().next().value
                next.delete(key)
            }
            return next
        }
        const current = next.get(chatKey)
        // A stopped/auto-continued old attempt must never overwrite a new one.
        if (!current || current.generationId !== generationId || current.outcome) return previous
        const value = { ...current }
        if (event.type === 'stage') {
            if (!diagnosticStages[event.stage] || value.stages.at(-1)?.stage === event.stage) return previous
            value.stages = value.stages.map((stage, i, all) => i === all.length - 1 ? { ...stage, endedTick: tick } : stage)
            value.stages.push({ stage: event.stage, tick })
            if (value.stages.length > MAX_DIAGNOSTIC_STAGES) { value.stages.shift(); value.omittedStages++ }
        } else if (event.type === 'context') {
            value.context = event.value
        } else if (event.type === 'budget') {
            value.budget = { inputTokens: count(event.inputTokens), outputTokens: count(event.outputTokens), maxContext: count(event.maxContext) }
        } else if (event.type === 'chunk') {
            value.chunks++; value.characters = count(event.characters)
            value.firstChunkTick ??= tick; value.lastChunkTick = tick
        } else if (event.type === 'image-cache') {
            value.imageCache = event.value
            value.imageCacheReasons = { ...value.imageCacheReasons, [event.value.reason]: (value.imageCacheReasons?.[event.value.reason] ?? 0) + 1 }
        } else if (event.type === 'image') {
            const key = event.reused ? 'imagesReused' : 'imagesRequested'
            value[key] = (value[key] ?? 0) + 1
        } else if (event.type === 'stop-requested') {
            value.stopRequested = true
        } else if (event.type === 'finish') {
            value.endedTick = tick; value.outcome = event.outcome
            value.stages = value.stages.map((stage, i, all) => i === all.length - 1 ? { ...stage, endedTick: tick } : stage)
        }
        next.set(chatKey, value)
        return next
    })
}

function updateAttempt(id: string, update: (value: RequestDiagnostic) => RequestDiagnostic): void {
    requestDiagnostics.update(previous => {
        const entry = [...previous].find(([, value]) => value.generationId === id && !value.outcome)
        if (!entry) return previous
        return new Map(previous).set(entry[0], update(entry[1]))
    })
}

export function recordRequestAttempt(id?: string): void {
    if (!id) return
    try { updateAttempt(id, value => ({ ...value, attempts: value.attempts + 1 })) } catch { /* UI only */ }
}

// Instrument only browser transport boundaries. A fetchNative result means
// headers arrived; globalFetch also reads/decodes the body. Neither exposes the
// provider's internal queue or direct->proxy fallback attempts.
export async function traceDiagnosticRequest<T>(id: string | undefined, boundary: 'headers' | 'body', run: () => Promise<T>, status: (result: T) => number): Promise<T> {
    const tick = performance.now()
    const row: RequestDiagnostic['network'][number] = { boundary, tick }
    let tracked = false
    try { if (id) updateAttempt(id, value => { tracked = true; return { ...value, network: [...value.network, row].slice(-12) } }) } catch { /* UI only */ }
    function finish(code?: number, failed = false) {
        if (!tracked) return
        try { updateAttempt(id!, value => ({ ...value, network: value.network.map(item => item === row ? {
            ...row, endedTick: performance.now(), status: Number.isInteger(code) && code >= 100 && code <= 599 ? code : undefined, failed,
        } : item) })) } catch { /* UI only */ }
    }
    try {
        const result = await run()
        let code: number
        try { code = status(result) } catch { /* no diagnostic status */ }
        finish(code)
        return result
    } catch (error) { finish(undefined, true); throw error }
}

// Reuse existing adapter telemetry where available, retaining only safe metrics
// after its toast is dismissed. Classic providers may not publish this channel.
requestStatuses.subscribe(statuses => {
    requestDiagnostics.update(previous => {
        let next = previous
        for (const [key, value] of previous) {
            const status = statuses.get(value.generationId)
            if (!status) continue
            const transport = { phase: status.phase, thinkingTokens: count(status.thinkingTokens),
                responseTokens: count(status.responseTokens), tokPerSec: Number.isFinite(status.tokPerSec) ? Math.max(0, status.tokPerSec) : 0, retryAttempt: count(status.retryAttempt || 0) }
            if (JSON.stringify(transport) === JSON.stringify(value.transport)) continue
            if (next === previous) next = new Map(previous)
            next.set(key, { ...value, transport })
        }
        return next
    })
})

export function diagnosticDuration(start: number, end: number): string {
    const seconds = Math.max(0, end - start) / 1000
    return seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`
}
