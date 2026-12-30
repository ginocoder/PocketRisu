// Browser display coalescing can wait for a frame. Headless Node has no frames;
// retain asynchronous scheduling there without adding DOM globals/polyfills.
export function scheduleStreamingFrame(callback: () => void): () => void {
    if (typeof globalThis.requestAnimationFrame === 'function' && typeof globalThis.cancelAnimationFrame === 'function') {
        const cancel = globalThis.cancelAnimationFrame.bind(globalThis)
        const frame = globalThis.requestAnimationFrame(callback)
        return () => cancel(frame)
    }
    const timer = setTimeout(callback, 0)
    return () => clearTimeout(timer)
}
