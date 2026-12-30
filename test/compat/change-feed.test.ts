import { it, expect } from 'vitest'
import { spawnServer } from './helpers/spawnServer'
import { createClient } from './helpers/client'
import { createSeedBackup } from './helpers/seed'
import { normalizeBackup } from './helpers/normalize'
const utils = require('../../server/node/utils.cjs')

it('another client receives committed chat identity and replays it after server restart', async () => {
    const srv = await spawnServer()
    try {
        let a = await createClient(srv.port, srv.password)
        await a.importBackup(createSeedBackup({ characterCount: 1, messagesPerChat: 2 }))
        const b = await createClient(srv.port, srv.password)
        const read = await b.fetch('/api/read', { headers: { 'file-path': Buffer.from('database/database.bin').toString('hex') } })
        const cursor = read.headers.get('x-state-cursor')!
        expect(cursor).toBeTruthy()
        const url = '/api/chat-content/test-char-0/0'
        const original = await a.fetch(url, { headers: { 'x-chat-id': 'chat-0-0' } })
        const chat = await utils.decodeRisuSave(Buffer.from(await original.arrayBuffer()))
        chat.message.push({ role: 'char', data: 'synthetic shared reply', time: 123456789, chatId: 'shared-message' })
        const saved = await a.fetch(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-chat-id': chat.id, 'x-chat-revision': original.headers.get('x-chat-revision')! }, body: new Uint8Array(utils.encodeRisuSaveLegacy(chat)) })
        expect(saved.status).toBe(200)
        const readFrame = async (client: any) => {
            const controller = new AbortController()
            const stream = await client.fetch('/api/changes?cursor=' + encodeURIComponent(cursor), { signal: controller.signal })
            expect(stream.headers.get('content-type')).toContain('text/event-stream')
            const reader = stream.body!.getReader(); let frame = ''
            try { while (!frame.includes('\n\n')) frame += new TextDecoder().decode((await reader.read()).value) }
            finally { controller.abort(); await reader.cancel().catch(() => {}) }
            return JSON.parse(frame.slice(6).split('\n\n')[0])
        }
        expect((await readFrame(b)).changes).toEqual([expect.objectContaining({ characterId: 'test-char-0', chatId: 'chat-0-0', kind: 'chat' })])
        await srv.crashAndRestart(); a = await createClient(srv.port, srv.password)
        expect((await readFrame(a)).changes).toHaveLength(1)
        const recovered = await a.fetch(url, { headers: { 'x-chat-id': chat.id } })
        const restored = await utils.decodeRisuSave(Buffer.from(await recovered.arrayBuffer()))
        expect(restored.message.at(-1)).toEqual(chat.message.at(-1))
        // Backup/export after recovery includes the acknowledged body as well.
        const backup = await a.exportBackup()
        const exported = normalizeBackup(backup) as any
        expect(exported.raw.characters[0].chats[0].message.at(-1)).toEqual(chat.message.at(-1))
    } finally { await srv.cleanup() }
})
