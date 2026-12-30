import { describe, test, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const { createImageObservations } = require('./image-observations.cjs')
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jucsAAAAASUVORK5CYII='
describe('factual observation cache', () => {
 test('deduplicates concurrent requests, persists observations and invalidates model changes', async () => {
  const db = new Database(':memory:'); let calls = 0
  const describe = async () => { calls++; await Promise.resolve(); return 'A synthetic house.' }
  const service = createImageObservations({ db, describe })
  const [a,b] = await Promise.all([service.observe(image,'vision-a'),service.observe(image,'vision-a')])
  expect(a.observation).toBe(b.observation); expect(calls).toBe(1)
  expect((await createImageObservations({ db, describe }).observe(image,'vision-a')).cached).toBe(true)
  await service.observe(image,'vision-b'); expect(calls).toBe(2);
  await createImageObservations({ db, describe, cacheNamespace: 'thinking-on' }).observe(image,'vision-b'); expect(calls).toBe(3); db.close()
 })
 test('rejects non-images and does not cache failed observations', async () => {
  const db = new Database(':memory:'); let calls = 0
  const service = createImageObservations({ db, describe: async () => { calls++; throw Error('failure') } })
  await expect(service.observe('data:image/png;base64,AAAA','v')).rejects.toThrow('INVALID_IMAGE')
  await expect(service.observe(image,'v')).rejects.toThrow('failure')
  await expect(service.observe(image,'v')).rejects.toThrow('failure')
  expect(calls).toBe(2); db.close()
 })
})

test('authenticated vision route caches observations and hides provider failures', async () => {
    const express = require('express')
    const { registerImageObservations } = require('./image-observations.cjs')
    const db = new Database(':memory:')
    const app = express()
    app.use(express.json())
    const realFetch = globalThis.fetch
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    let providerCalls = 0
    let providerBody: any
    globalThis.fetch = (async (input: any, init: any) => {
        if (String(input).startsWith('https://vision.invalid/')) {
            providerCalls++
            providerBody = JSON.parse(init.body)
            return new Response(JSON.stringify({ choices: [{ message: { content: 'A small image; details are uncertain.' } }] }), { headers: { 'content-type': 'application/json' } })
        }
        return realFetch(input, init)
    }) as typeof fetch
    registerImageObservations(app, {
        db,
        auth: async (req: any, res: any) => { if (req.headers['test-auth'] === 'yes') return true; res.status(401).end(); return false },
        env: { POCKETRISU_VISION_ENDPOINT: 'https://vision.invalid/completions', POCKETRISU_VISION_MODEL: 'fixture-model', POCKETRISU_VISION_ENABLE_THINKING: 'true', POCKETRISU_VISION_MAX_TOKENS: '4096', POCKETRISU_VISION_TIMEOUT_MS: '300000' },
    })
    const server = await new Promise<any>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
    try {
        const endpoint = `http://127.0.0.1:${server.address().port}/api/image-observations`
        const request = (data: string, auth = true) => realFetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { 'test-auth': 'yes' } : {}) }, body: JSON.stringify({ data }) })
        expect((await request(image, false)).status).toBe(401)
        expect((await request('data:image/png;base64,YmFk')).status).toBe(400)
        const results = await Promise.all([request(image), request(image)])
        expect(results.map(r => r.status)).toEqual([200, 200])
        expect(providerCalls).toBe(1)
        expect(providerBody.model).toBe('fixture-model')
        expect(providerBody.enable_thinking).toBe(true)
        expect(timeoutSpy).toHaveBeenCalledWith(300000)
        expect(providerBody.max_tokens).toBe(4096)
        expect(await (await realFetch(endpoint + '/status', { headers: { 'test-auth': 'yes' } })).json()).toMatchObject({ configured: true, thinkingRequested: true, model: 'fixture-model', timeoutMs: 300000 })
        expect(providerBody.messages[1].content[0].image_url.url).toBe(image)
        expect((await (await request(image)).json()).cached).toBe(true)
        expect(providerCalls).toBe(1)
    } finally {
        globalThis.fetch = realFetch
        timeoutSpy.mockRestore()
        await new Promise<void>(resolve => server.close(() => resolve()))
        db.close()
    }
})

test('failed observation is not cached and model change invalidates the cache key', async () => {
    const db = new Database(':memory:')
    let calls = 0
    const service = createImageObservations({ db, describe: async () => { calls++; if (calls === 1) throw Error('fixture failure'); return 'Visible facts.' } })
    try {
        await expect(service.observe(image, 'a')).rejects.toThrow('fixture failure')
        await service.observe(image, 'a')
        await service.observe(image, 'a')
        await service.observe(image, 'b')
        expect(calls).toBe(3)
    } finally { db.close() }
})


test('rejects truncated image payloads before calling a vision provider', async () => {
    const db = new Database(':memory:'); let calls = 0
    const service = createImageObservations({ db, describe: async () => { calls++; return 'never'; } })
    try {
        const truncated = 'data:image/png;base64,' + Buffer.from([137,80,78,71,13,10,26,10,1,2,3]).toString('base64')
        await expect(service.observe(truncated, 'vision')).rejects.toThrow('INVALID_IMAGE')
        expect(calls).toBe(0)
    } finally { db.close() }
})

test('returns safe actionable failure codes without raw provider messages', async () => {
    const express = require('express')
    const { registerImageObservations } = require('./image-observations.cjs')
    const realFetch = globalThis.fetch
    let outcome = 'unauthorized'
    globalThis.fetch = (async (url: any, init: any) => {
        if (!String(url).startsWith('https://vision.invalid/')) return realFetch(url, init)
        if (outcome === 'unauthorized') return new Response('private provider error', { status: 401 })
        if (outcome === 'limited') return new Response(JSON.stringify({ error: { code: 'upstream_rate_limit', type: 'rate_limit_error', message: 'private error body' } }), { status: 429, headers: { 'retry-after': '60' } })
        if (outcome === 'timeout') throw Object.assign(Error('private endpoint'), { name: 'TimeoutError' })
        if (outcome === 'network') throw new TypeError('private endpoint')
        if (outcome === 'invalid') return new Response('not JSON')
        return new Response(JSON.stringify({ choices: [{ message: { content: '', reasoning_content: 'private reasoning' } }] }))
    }) as typeof fetch
    const db = new Database(':memory:'); const app = express(); app.use(express.json())
    registerImageObservations(app, { db, auth: async () => true, env: { POCKETRISU_VISION_ENDPOINT: 'https://vision.invalid/completions', POCKETRISU_VISION_MODEL: 'fixture' } })
    const server = await new Promise<any>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
    try {
        for (const [scenario, code] of [['unauthorized', 'VISION_PROVIDER_HTTP_401'], ['timeout', 'VISION_TIMEOUT'], ['network', 'VISION_NETWORK_ERROR'], ['invalid', 'VISION_INVALID_RESPONSE'], ['empty', 'VISION_EMPTY_CONTENT']]) {
            outcome = scenario
            const result = await realFetch(`http://127.0.0.1:${server.address().port}/api/image-observations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: image }) })
            expect(result.status).toBe(502); expect(await result.json()).toEqual({ code })
        }
        outcome = 'limited'
        const limited = await realFetch(`http://127.0.0.1:${server.address().port}/api/image-observations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: image }) })
        expect(await limited.json()).toEqual({ code: 'VISION_PROVIDER_HTTP_429', providerCode: 'upstream_rate_limit', providerType: 'rate_limit_error', retryAfter: '60' })
        const status = await (await realFetch(`http://127.0.0.1:${server.address().port}/api/image-observations/status`)).json()
        expect(status.lastFailure).toMatchObject({ code: 'VISION_PROVIDER_HTTP_429', providerCode: 'upstream_rate_limit', retryAfter: '60' })
        expect(status.endpoint).toBe('https://vision.invalid/completions')
        expect(JSON.stringify(status)).not.toContain('private error body')

    } finally { globalThis.fetch = realFetch; await new Promise<void>(resolve => server.close(() => resolve())); db.close() }
})

test('permits LM Studio HTTP only on literal loopback addresses', () => {
    const { registerImageObservations } = require('./image-observations.cjs')
    const db = new Database(':memory:')
    const app = { get() {}, post() {}, put() {} }
    try {
        for (const endpoint of ['http://127.0.0.1:1234/v1/chat/completions', 'http://[::1]:1234/v1/chat/completions', 'https://vision.invalid/completions']) {
            expect(() => registerImageObservations(app, { db, auth: async () => true, env: { POCKETRISU_VISION_ENDPOINT: endpoint, POCKETRISU_VISION_MODEL: 'fixture' } })).not.toThrow()
        }
        for (const endpoint of ['http://192.0.2.1:1234/v1/chat/completions', 'http://example.com/v1/chat/completions', 'http://127.0.0.1.evil.test/completions', 'http://example:dummy@127.0.0.1:1234/completions']) {
            expect(() => registerImageObservations(app, { db, auth: async () => true, env: { POCKETRISU_VISION_ENDPOINT: endpoint, POCKETRISU_VISION_MODEL: 'fixture' } })).toThrow()
        }
    } finally { db.close() }
})


test('rejects invalid vision timeout settings before any provider call', () => {
    const { registerImageObservations } = require('./image-observations.cjs')
    const db = new Database(':memory:')
    try {
        for (const timeout of ['NaN', '-1', '0', '999', '600001', '1500.5']) {
            expect(() => registerImageObservations({ get() {}, post() {}, put() {} }, { db, auth: async () => true, env: { POCKETRISU_VISION_TIMEOUT_MS: timeout } })).toThrow('Invalid vision timeout')
        }
    } finally { db.close() }
})

test('strips explicit and implicit thinking before caching or returning observations', async () => {
    const { finalObservation } = require('./image-observations.cjs')
    expect(finalObservation('<think>private analysis</think> A spruce house.')).toBe('A spruce house.')
    expect(finalObservation('private implicit analysis\n</think>\nA spruce house.')).toBe('A spruce house.')
    expect(finalObservation('<think>first</think><think>second</think> Visible facts.')).toBe('Visible facts.')
    expect(finalObservation('Visible facts.')).toBe('Visible facts.')
    expect(() => finalObservation('<think>unfinished private reasoning')).toThrow('VISION_EMPTY_CONTENT')
    expect(() => finalObservation('private reasoning</think>')).toThrow('VISION_EMPTY_CONTENT')
    const db = new Database(':memory:'); let calls = 0
    const service = createImageObservations({ db, describe: async () => { calls++; return 'private implicit reasoning</think>Visible facts.' } })
    try {
        expect((await service.observe(image, 'local-vlm')).observation).toBe('Visible facts.')
        expect((await service.observe(image, 'local-vlm')).observation).toBe('Visible facts.')
        expect(calls).toBe(1)
        expect((db.prepare('SELECT observation FROM image_observations').get() as any).observation).toBe('Visible facts.')
    } finally { db.close() }
})

test('classifies invalid attachment input without logging its contents', async () => {
    const db = new Database(':memory:'); let calls = 0
    const service = createImageObservations({ db, describe: async () => { calls++; return 'unused' } })
    try {
        await expect(service.observe('data:image/gif;base64,R0lGODlh', 'fixture')).rejects.toMatchObject({ message: 'INVALID_IMAGE', imageReason: 'unsupported-format-or-data-uri' })
        await expect(service.observe('data:image/png;base64,YmFk', 'fixture')).rejects.toMatchObject({ imageReason: 'signature-mismatch' })
        expect(calls).toBe(0)
    } finally { db.close() }
})

test('normalizes mislabeled image MIME for inference without changing bytes or duplicating cache', async () => {
    const db = new Database(':memory:'); let calls = 0
    const original = image.replace('image/png', 'image/jpeg')
    const service = createImageObservations({ db, describe: async (data: string) => { calls++; expect(data).toBe(image); return 'Visible facts.' } })
    try {
        expect((await service.observe(original, 'v')).observation).toBe('Visible facts.')
        expect((await service.observe(image, 'v')).cached).toBe(true)
        expect(calls).toBe(1)
        expect(original).toContain('image/jpeg')
        await expect(service.observe('data:image/png;base64,' + Buffer.from('GIF89a').toString('base64'), 'v')).rejects.toMatchObject({ diagnostics: { declaredMime: 'image/png', detectedFormat: 'gif' } })
    } finally { db.close() }
})
