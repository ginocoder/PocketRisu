import { afterEach, expect, test, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import RequestDiagnostics from './RequestDiagnostics.svelte'
import { recordPipelineDiagnostic as record, requestDiagnostics } from '../../ts/process/requestDiagnostics'

afterEach(() => { requestDiagnostics.set(new Map()); vi.useRealTimers() })
test('renders a collapsed accessible panel, updates live, freezes totals and cleans its timer', async () => {
    vi.useFakeTimers()
    const target = document.createElement('div'); document.body.append(target)
    const app = mount(RequestDiagnostics, { target, props: { chatKey: 'a' } })
    try {
        flushSync(); expect(target.querySelector('details')).toBeNull()
        record('b', 'other', { type: 'start' }); flushSync()
        expect(target.querySelector('details')).toBeNull()
        record('a', 'id', { type: 'start' }); flushSync()
        const details = target.querySelector('details')!
        expect(details.open).toBe(false)
        expect(details.getAttribute('aria-label')).toBe('Request diagnostics')
        details.querySelector('summary')!.click()
        expect(details.open).toBe(true)
        record('a', 'id', { type: 'stage', stage: 'request' }); flushSync()
        record('a', 'id', { type:'context', value: {
            mode:'adaptive', input:300, reserve:1024, remaining:10676,
            components:{identity:150, history:150}, roles:['system','user'], range:[4,7],
            included:0, excluded:2, boundary:'pause', omitted:{inactive:0,duplicate:1,unrelated:1,budget:0},
        } }); flushSync()
        expect(target.textContent).toContain('300 estimated input tokens')
        expect(target.textContent).toContain('system → user')
        expect(target.textContent).toContain('4–7')
        expect(target.textContent).toContain('Excluded · duplicate')
        vi.advanceTimersByTime(31000); flushSync()
        expect(target.textContent).toContain('31.0s')
        expect(target.textContent).toContain('over 30 seconds')
        expect(vi.getTimerCount()).toBe(1)
        record('a', 'id', { type: 'chunk', characters: 25 }); flushSync()
        expect(vi.getTimerCount()).toBe(1)
        record('a', 'id', { type: 'finish', outcome: 'completed' }); flushSync()
        expect(vi.getTimerCount()).toBe(0)
        const finished = target.textContent
        vi.advanceTimersByTime(10000); flushSync()
        expect(target.textContent).toBe(finished)
        expect(finished).toContain('Completed locally')
        expect(finished).toContain('not a server-save acknowledgement')
    } finally { await unmount(app); target.remove() }
    expect(vi.getTimerCount()).toBe(0)
})
