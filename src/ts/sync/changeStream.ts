import type { ChangeBatch } from './types'
export type { ChangeBatch } from './types'

export function startChangeStream({ open, reconcile, cursor: initial = null }: {
    open: (cursor: string | null, signal: AbortSignal) => Promise<Response>
    reconcile: (batch: ChangeBatch) => Promise<boolean>
    cursor?: string | null
}) {
    let stopped = false
    let controller: AbortController
    let cursor = initial
    const run = async () => {
        while (!stopped) {
            controller = new AbortController()
            try {
                const response = await open(cursor, controller.signal)
                if (!response.ok || !response.body) throw Error('Change stream unavailable')
                const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
                let buffer = ''
                try {
                    while (!stopped) {
                        const { value, done } = await reader.read()
                        if (done) break
                        buffer += value
                        if (buffer.length > 512_000) throw Error('Oversized change frame')
                        let boundary: number
                        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
                            const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2)
                            if (!frame.startsWith('data: ')) continue
                            const batch: ChangeBatch = JSON.parse(frame.slice(6))
                            if (typeof batch.epoch !== 'string' || !Number.isSafeInteger(batch.sequence) || !Array.isArray(batch.changes)) throw Error('Invalid change frame')
                            if (!await reconcile(batch)) throw Error('Local edits pending')
                            cursor = JSON.stringify({ epoch: batch.epoch, sequence: batch.sequence })
                        }
                    }
                } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
            } catch { /* Reconnect from the last APPLIED cursor; local drafts stay. */ }
            finally { controller.abort() }
            if (!stopped) await new Promise(resolve => setTimeout(resolve, 2000))
        }
    }
    void run()
    return () => { stopped = true; controller?.abort() }
}
