import { afterEach, expect, test, vi } from 'vitest'
import { scheduleStreamingFrame } from './streamingFrame'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
test('uses browser frames and their matching cancellation function', () => {
    const request = vi.fn(() => 42), cancel = vi.fn(), callback = vi.fn()
    vi.stubGlobal('requestAnimationFrame', request); vi.stubGlobal('cancelAnimationFrame', cancel)
    const stop = scheduleStreamingFrame(callback)
    expect(request).toHaveBeenCalledWith(callback)
    stop(); expect(cancel).toHaveBeenCalledWith(42)
})
test('uses a cancellable asynchronous timer without browser APIs', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', undefined); vi.stubGlobal('cancelAnimationFrame', undefined)
    const callback = vi.fn()
    const stop = scheduleStreamingFrame(callback)
    expect(callback).not.toHaveBeenCalled()
    stop(); vi.runAllTimers(); expect(callback).not.toHaveBeenCalled()
    scheduleStreamingFrame(callback); vi.runAllTimers(); expect(callback).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
})
