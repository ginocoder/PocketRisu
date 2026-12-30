import { describe, test, expect } from 'vitest'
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
  await service.observe(image,'vision-b'); expect(calls).toBe(2); db.close()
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
        env: { POCKETRISU_VISION_ENDPOINT: 'https://vision.invalid/completions', POCKETRISU_VISION_MODEL: 'fixture-model' },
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
        expect(providerBody.messages[1].content[0].image_url.url).toBe(image)
        expect((await (await request(image)).json()).cached).toBe(true)
        expect(providerCalls).toBe(1)
    } finally {
        globalThis.fetch = realFetch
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
