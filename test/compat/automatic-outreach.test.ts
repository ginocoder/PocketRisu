import { it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { spawnServer } from './helpers/spawnServer'
import { createClient } from './helpers/client'
import { encodeBackup } from './helpers/encode'
const utils = require('../../server/node/utils.cjs')
it('automatically discovers an opportunity, uses normal generation and never repeats it on restart', async () => {
    let decisions = 0, replies = 0
    const provider = createServer(async (req, res) => {
        let raw = ''; for await (const chunk of req) raw += chunk
        const body = JSON.parse(raw)
        const decision = body.max_tokens === 256
        if (decision) decisions++; else replies++
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ choices: [{ message: { content: decision ? JSON.stringify({ send: true, reason: 'Follow up on the exam mentioned in memory', priority: 'normal' }) : 'REPLY: how did it go?' } }] }))
    })
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
    const srv = await spawnServer({ env: { POCKETRISU_HEADLESS_ENABLED: 'true', POCKETRISU_PROACTIVE_ENABLED: 'true', POCKETRISU_TEST_ALLOW_LOOPBACK_INFERENCE: 'true', POCKETRISU_TEST_SCHEDULER_MS: '50' } })
    try {
        let client = await createClient(srv.port, srv.password)
        const database = JSON.parse(await readFile(new URL('../fixtures/characters/synthetic-character.json', import.meta.url), 'utf8'))
        database.customModels[0].url = `http://127.0.0.1:${(provider.address() as any).port}/v1/chat/completions`
        database.customModels[0].key = 'synthetic-key'; database.requestRetrys = 0
        expect((await client.importBackup(encodeBackup([{ name: 'database.risudat', data: Buffer.from(utils.encodeRisuSaveLegacy(database)) }]))).ok).toBe(true)
        const defaults = (await (await client.fetch('/api/proactivity')).json()).defaults
        const policy = { ...defaults, automaticDiscovery: true, discoveryIntervalMs: 1800000, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, quietStart: 0, quietEnd: 0, inactivityMs: 60000, dailyLimit: 1 }
        await client.fetch('/api/proactivity/character', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, policy: { ...policy, automaticDiscovery: false } }) })
        await new Promise(resolve => setTimeout(resolve, 150))
        expect(decisions).toBe(0); expect(replies).toBe(0)
        expect((await client.fetch('/api/proactivity/character', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, policy }) })).status).toBe(200)
        let events: any[] = []
        const deadline = Date.now() + 10000
        do { events = await (await client.fetch('/api/proactivity/character/events')).json(); if (events.some(event => event.status === 'sent')) break; await new Promise(resolve => setTimeout(resolve, 30)) } while (Date.now() < deadline)
        expect(events.filter(event => event.status === 'sent')).toHaveLength(1)
        expect(JSON.parse(events[0].payload).automatic).toBe(true)
        expect(decisions).toBe(1); expect(replies).toBe(1)
        await srv.crashAndRestart(); client = await createClient(srv.port, srv.password)
        await new Promise(resolve => setTimeout(resolve, 150))
        expect(replies).toBe(1)
        const chat = await utils.decodeRisuSave(Buffer.from(await (await client.fetch('/api/chat-content/character/0', { headers: { 'x-chat-id': 'chat' } })).arrayBuffer()))
        expect(chat.message.at(-1).data).toBe('how did it go?')
    } finally { await srv.cleanup(); await new Promise<void>(resolve => provider.close(() => resolve())) }
})
