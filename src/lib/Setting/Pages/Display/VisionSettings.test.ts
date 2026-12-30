import { test, expect, vi } from 'vitest'
import { mount, unmount } from 'svelte'
const mock = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('src/ts/globalApi.svelte', () => ({ forageStorage: { realStorage: { requestVisionConfig: (...args: any[]) => mock.request(...args) } } }))
import VisionSettings from './VisionSettings.svelte'
test('vision settings never display a stored key and clear replacement input after save', async () => {
    mock.request.mockImplementation(async (init: RequestInit = {}) => new Response(JSON.stringify(init.method === 'PUT' ? {ok:true} : {enabled:true,endpoint:'https://vision.invalid/completions',model:'fixture',hasKey:true,thinking:'default',maxTokens:1024,timeoutMs:60000,persistent:true})))
    const target = document.createElement('div'); document.body.append(target)
    const app = mount(VisionSettings, { target })
    try {
        await vi.waitFor(() => expect(target.textContent).toContain('Settings persist'))
        const field = target.querySelector('input[type=password]') as HTMLInputElement
        expect(field.value).toBe(''); expect(field.placeholder).toContain('Key stored')
        field.value='synthetic-replacement'; field.dispatchEvent(new Event('input',{bubbles:true}))
        target.querySelector('button')!.click()
        await vi.waitFor(() => expect(target.textContent).toContain('Saved.'))
        const call = mock.request.mock.calls.find(([arg])=>arg.method === 'PUT')!
        expect(JSON.parse(call[0].body).key).toBe('synthetic-replacement')
        expect(field.value).toBe('')
    } finally { await unmount(app); target.remove(); mock.request.mockReset() }
})
