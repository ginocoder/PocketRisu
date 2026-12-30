import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { get } from 'svelte/store'
import { diagnosticDuration, MAX_DIAGNOSTIC_CHATS, MAX_DIAGNOSTIC_STAGES, recordPipelineDiagnostic as record, requestDiagnostics, recordRequestAttempt, traceDiagnosticRequest } from './requestDiagnostics'
import { appendText, endStatus, requestStatuses, startStatus, stopStatusTimer } from '../status/requestStatus'
import { createCharacterRequests } from './request/characterRequestCore'

beforeEach(() => { requestDiagnostics.set(new Map()); requestStatuses.set(new Map()); vi.useFakeTimers() })
afterEach(() => { stopStatusTimer(); vi.useRealTimers() })
test('scopes histories to chat and attempt, freezes completed stages and ignores stale owners', () => {
    record('a', 'old', { type: 'start' }); record('b', 'other', { type: 'start' })
    vi.advanceTimersByTime(2500)
    record('a', 'new', { type: 'start' }); record('a', 'old', { type: 'finish', outcome: 'failed' })
    record('a', 'new', { type: 'stage', stage: 'memory' })
    vi.advanceTimersByTime(5000)
    record('a', 'new', { type: 'finish', outcome: 'completed' })
    const trace = get(requestDiagnostics).get('a')!
    expect(trace.generationId).toBe('new'); expect(trace.outcome).toBe('completed')
    expect(trace.endedTick! - trace.stages.at(-1)!.tick).toBe(5000)
    expect(get(requestDiagnostics).get('b')?.outcome).toBeUndefined()
    record('a', 'new', { type: 'chunk', characters: 12 })
    expect(get(requestDiagnostics).get('a')).toBe(trace)
})
test('retains only bounded metadata and rejects raw transport text from the diagnostic copy', () => {
    record('a', 'id', { type: 'start' })
    startStatus('id', { kind: 'main', label: 'SECRET label', chatId: 'a', now: Date.now() })
    appendText('id', { thinking: 'SECRET reasoning', response: 'SECRET answer' }, Date.now())
    endStatus('id', 'failed', { now: Date.now(), error: 'SECRET key in provider body' })
    record('a', 'id', { type: 'finish', outcome: 'failed' })
    requestStatuses.set(new Map())
    const trace = get(requestDiagnostics).get('a')!
    expect(trace.transport?.phase).toBe('failed')
    expect(JSON.stringify(trace)).not.toContain('SECRET')
    for (let i = 0; i < 100; i++) record('a', 'unused', { type: 'stage', stage: 'vision' })
    expect(get(requestDiagnostics).get('a')).toBe(trace)
})
test('bounds image/history transitions and chat retention', () => {
    record('a', 'id', { type: 'start' })
    for (let i = 0; i < 200; i++) record('a', 'id', { type: 'stage', stage: i % 2 ? 'history' : 'vision' })
    expect(get(requestDiagnostics).get('a')?.stages).toHaveLength(MAX_DIAGNOSTIC_STAGES)
    expect(get(requestDiagnostics).get('a')?.omittedStages).toBe(137)
    for (let i = 0; i < 25; i++) {
        record(String(i), String(i), { type: 'start' })
        record(String(i), String(i), { type: 'finish', outcome: 'completed' })
    }
    expect(get(requestDiagnostics).size).toBe(MAX_DIAGNOSTIC_CHATS)
    expect(get(requestDiagnostics).has('a')).toBe(true)
})
test('formats elapsed durations and clamps clock differences', () => {
    expect(diagnosticDuration(100, 0)).toBe('0.0s')
    expect(diagnosticDuration(0, 62000)).toBe('1m 2s')
})
test('measures real transport boundaries, retains HTTP codes and preserves result/error identity', async () => {
    record('a', 'id', { type: 'start' }); recordRequestAttempt('id'); recordRequestAttempt('id')
    let release: (response: Response) => void
    const request = traceDiagnosticRequest('id', 'headers', () => new Promise<Response>(resolve => { release = resolve }), result => result.status)
    vi.advanceTimersByTime(12000)
    expect(get(requestDiagnostics).get('a')?.network[0].endedTick).toBeUndefined()
    const response = new Response(null, { status: 429 })
    release!(response); expect(await request).toBe(response)
    const row = get(requestDiagnostics).get('a')!.network[0]
    expect(row.status).toBe(429); expect(row.endedTick! - row.tick).toBe(12000)
    const error = Error('SECRET upstream body')
    await expect(traceDiagnosticRequest('id', 'body', () => Promise.reject(error), () => 200)).rejects.toBe(error)
    expect(get(requestDiagnostics).get('a')!.network[1].failed).toBe(true)
    expect(get(requestDiagnostics).get('a')!.attempts).toBe(2)
    expect(JSON.stringify(get(requestDiagnostics).get('a'))).not.toContain('SECRET')
    record('a', 'replacement', { type: 'start' })
    await traceDiagnosticRequest('id', 'headers', () => Promise.resolve(response), result => result.status)
    expect(get(requestDiagnostics).get('a')!.network).toEqual([])
})
test('counts configured request retries without adding requests or changing failure policy', async () => {
    record('a', 'id', { type: 'start' })
    const send = vi.fn().mockResolvedValueOnce({ type: 'fail', result: 'first' }).mockResolvedValue({ type: 'success', result: 'reply' })
    const runtime = {
        getDatabase: () => ({ requestRetrys: 1 }), getTools: async () => [], getCurrentCharacter: () => null,
        pluginV2: { replacerbeforeRequest: new Set(), replacerafterRequest: new Set() },
        clone: structuredClone, risuUnescape: (text: string) => text, requestChatDataMain: send, onAttempt: recordRequestAttempt,
    }
    const requests = createCharacterRequests(runtime as any)
    expect(await requests.requestChatData({ chatId: 'id', formated: [], bias: {} }, 'model')).toMatchObject({ type: 'success', result: 'reply' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(get(requestDiagnostics).get('a')?.attempts).toBe(2)
    runtime.onAttempt = () => { throw Error('Broken observer') }
    expect(await requests.requestChatData({ chatId: 'id', formated: [], bias: {} }, 'model')).toMatchObject({ type: 'success', result: 'reply' })
    expect(send).toHaveBeenCalledTimes(3)
})
