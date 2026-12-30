import { it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { spawnServer } from './helpers/spawnServer'
import { createClient } from './helpers/client'
import { encodeBackup } from './helpers/encode'
const utils = require('../../server/node/utils.cjs')

it.each([false,true])('generates with no browser, commits once, protects old clients, and survives a crash (adaptive %s)', async adaptive => {
    let calls = 0; let wire: any
    const provider = createServer(async (req, res) => {
        let input = ''; for await (const part of req) input += part
        calls++; wire = JSON.parse(input)
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ choices: [{ message: { content: 'REPLY: yeah, how did the exam go?' } }] }))
    })
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
    const port = (provider.address() as any).port
    const srv = await spawnServer({ env: { POCKETRISU_HEADLESS_ENABLED: 'true', POCKETRISU_TEST_ALLOW_LOOPBACK_INFERENCE: 'true' } })
    try {
        let client = await createClient(srv.port, srv.password)
        const database = JSON.parse(await readFile(new URL('../fixtures/characters/synthetic-character.json', import.meta.url), 'utf8'))
        database.customModels[0].url = `http://127.0.0.1:${port}/v1/chat/completions`
        database.customModels[0].key = 'synthetic-key'
        database.requestRetrys = 0
        database.adaptiveContext = adaptive
        const history = Array.from({length:40},(_,i) => ({role:i%2?'char':'user', chatId:'past-'+i,
            data:'prior exchange '+i,time:1794938000000+i*1000}))
        database.characters[0].chats[0].message.unshift(...history)
        // A historical speaker may no longer be in active characters after deactivation.
        database.characters[0].chats[0].message.find((message:any)=>message.role==='char').saying='deactivated-other-character'
        const imported = await client.importBackup(encodeBackup([{ name: 'database.risudat', data: Buffer.from(utils.encodeRisuSaveLegacy(database)) }]))
        expect(imported.ok).toBe(true)
        const path = '/api/chat-content/character/0'
        const readEpoch = async () => {
            const root = await client.fetch('/api/read', { headers: { 'file-path': Buffer.from('database/database.bin').toString('hex') } })
            expect(root.status).toBe(200)
            return JSON.parse(root.headers.get('x-state-cursor')!).epoch
        }
        const originalEpoch = await readEpoch()
        const original = await client.fetch(path, { headers: { 'x-chat-id': 'chat' } })
        const originalBody = new Uint8Array(await original.arrayBuffer())
        const submit = () => client.fetch('/api/character-jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'logical-turn-1', characterId: 'character', chatId: 'chat' }) })
        expect((await submit()).status).toBe(202)
        let job: any
        const until = Date.now() + 10_000
        do {
            job = await (await client.fetch('/api/character-jobs/logical-turn-1')).json()
            if (['committed', 'failed', 'uncertain', 'cancelled'].includes(job.state)) break
            await new Promise(resolve => setTimeout(resolve, 50))
        } while (Date.now() < until)
        expect(job).toMatchObject({ state: 'committed', errorCode: null })
        expect(calls).toBe(1)
        expect(wire.model).toBe('deepseek-ai/DeepSeek-V3.2')
        expect(JSON.stringify(wire.messages).includes('prior exchange 0')).toBe(!adaptive)
        expect(wire.max_tokens).toBe(1024)
        expect(wire.temperature).toBe(0.8)
        expect(JSON.stringify(wire.messages)).toContain('Rin has dry humor')
        expect(wire.messages.some((message: any) => message.content.includes('hey nerd'))).toBe(true)
        const result = await client.fetch(path, { headers: { 'x-chat-id': 'chat' } })
        const chat = await utils.decodeRisuSave(Buffer.from(await result.arrayBuffer()))
        expect(chat.message).toHaveLength(4 + history.length)
        expect(chat.message.at(-1)).toMatchObject({ role: 'char', data: 'yeah, how did the exam go?' })
        expect(chat.message.at(-1).chatId).toBeTruthy()
        // An old full replacement must fail even without optional revision or session support.
        const stale = await client.fetch(path, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-chat-id': 'chat', 'x-state-epoch': originalEpoch }, body: originalBody })
        expect(stale.status).toBe(409)
        expect((await stale.json()).code).toBe('STORE_EPOCH_CONFLICT')
        expect((await submit()).status).toBe(202)
        await srv.crashAndRestart(); client = await createClient(srv.port, srv.password)
        const restarted = await client.fetch(path, { headers: { 'x-chat-id': 'chat' } })
        const persisted = await utils.decodeRisuSave(Buffer.from(await restarted.arrayBuffer()))
        expect(persisted.message).toEqual(chat.message)
        expect(await (await client.fetch('/api/character-jobs/logical-turn-1')).json()).toMatchObject({ state: 'committed' })
        expect(calls).toBe(1)
    } finally {
        await srv.cleanup()
        await new Promise<void>(resolve => provider.close(() => resolve()))
    }
})
