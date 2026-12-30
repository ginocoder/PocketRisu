import { it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import Database from 'better-sqlite3'
import path from 'node:path'
import { createServer } from 'node:http'
import { spawnServer } from './helpers/spawnServer'
import { createClient } from './helpers/client'
import { encodeBackup } from './helpers/encode'
const { createPushService } = require('../../server/node/web-push.cjs')
const utils = require('../../server/node/utils.cjs')

it('background scheduler declines irrelevant outreach then generates a contextual turn exactly once', async () => {
    let failDecision = false; let failReply = false; let decisions = 0; let replies = 0; let characterWire: any; let decisionContext: any
    const provider = createServer(async (req, res) => {
        let input = ''; for await (const part of req) input += part
        const body = JSON.parse(input)
        let content
        if (body.max_tokens === 256) {
            if(failDecision){res.statusCode=429;res.setHeader('content-type','application/json');res.end(JSON.stringify({error:{message:'private decision-provider payload'}}));return;}
            decisions++; decisionContext = JSON.parse(body.messages[1].content)
            content = JSON.stringify({ send: !decisionContext.opportunity.description.includes('skip-me'), reason: 'Follow up on the exam mentioned in memory', priority: 'normal' })
        } else { replies++; if (failReply) { res.statusCode=429;res.setHeader('content-type','application/json');res.end(JSON.stringify({error:{message:'synthetic sensitive provider detail'}}));return; } characterWire = body; content = 'REPLY: so how was that exam?' }
        res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content } }] }))
    })
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
    const providerPort = (provider.address() as any).port
    const srv = await spawnServer({ env: { POCKETRISU_HEADLESS_ENABLED: 'true', POCKETRISU_PROACTIVE_ENABLED: 'true', POCKETRISU_TEST_ALLOW_LOOPBACK_INFERENCE: 'true', POCKETRISU_TEST_SCHEDULER_MS: '50' }, seedSave: async saveDir => {
        const db = new Database(path.join(saveDir, 'risuai.db'))
        const push = createPushService({ db, send: async () => { throw Error('Real transport forbidden') } })
        push.subscribe({ endpoint: 'https://web.push.apple.com/synthetic-device', keys: {
            p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url'),
        } })
        db.close()
    } })
    try {
        let client = await createClient(srv.port, srv.password)
        const database = JSON.parse(await readFile(new URL('../fixtures/characters/synthetic-character.json', import.meta.url), 'utf8'))
        database.customModels[0].url = `http://127.0.0.1:${providerPort}/v1/chat/completions`
        database.customModels[0].key = 'synthetic-key'; database.requestRetrys = 0
        const preset = database.memoryPresets[0]; preset.canon.settings.recentMemoryRatio = 1; preset.canon.settings.similarMemoryRatio = 0
        database.memoryPresetId = preset.id
        const chat = database.characters[0].chats[0]
        chat.memoryPresetId = preset.id; chat.supaMemory = true
        chat.hypaV3Data = { summaries: [{ text: 'Alex has an exam at nine.', chatMemos: ['m0'], isImportant: true, tags: ['exam'] }] }
        expect((await client.importBackup(encodeBackup([{ name: 'database.risudat', data: Buffer.from(utils.encodeRisuSaveLegacy(database)) }]))).ok).toBe(true)
        const config = await (await client.fetch('/api/proactivity')).json()
        const policy = { ...config.defaults, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, quietStart: 0, quietEnd: 0, cooldownMs: 60_000, inactivityMs: 60_000 }
        const save = await client.fetch('/api/proactivity/character', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, policy }) })
        expect(save.status).toBe(200)
        const schedule = (id: string, description: string) => client.fetch('/api/proactivity/character/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, chatId: 'chat', dueAt: Date.now() - 1, expiresAt: Date.now() + 3600_000, description, sourceMessageId: 'm0' }) })
        const waitEvent = async (id: string, status: string, reason?:string) => {
            let event: any
            const until = Date.now() + 10_000
            do {
                const events = await (await client.fetch('/api/proactivity/character/events')).json()
                event = events.find((event: any) => event.id === id)
                if ((event?.status === status && (!reason || event.reasonCode===reason)) || ['failed', 'uncertain', 'blocked', 'cancelled'].includes(event?.status)) break
                await new Promise(resolve => setTimeout(resolve, 30))
            } while (Date.now() < until)
            expect(event).toMatchObject({ id, status })
            return event
        }
        expect((await schedule('no-send', 'skip-me: no meaningful reason')).status).toBe(201)
        await waitEvent('no-send', 'declined')
        expect(decisions).toBe(1); expect(replies).toBe(0)
        expect((await schedule('exam-followup', 'Ask about the exam that should be over')).status).toBe(201)
        await waitEvent('exam-followup', 'sent')
        expect(decisions).toBe(2); expect(replies).toBe(1)
        expect(decisionContext.currentTime).toMatchObject({ timezone: policy.timezone, local: expect.any(String), utc: expect.any(String) })
        expect(decisionContext.scheduledTime.timezone).toBe(policy.timezone)
        expect(decisionContext.relevantMemories.some((memory: string) => memory.includes('exam at nine'))).toBe(true)
        expect(JSON.stringify(characterWire.messages)).toContain('Alex has an exam at nine.')
        expect(JSON.stringify(characterWire.messages)).toContain('Conversation timing')
        const response = await client.fetch('/api/chat-content/character/0', { headers: { 'x-chat-id': 'chat' } })
        const persisted = await utils.decodeRisuSave(Buffer.from(await response.arrayBuffer()))
        expect(persisted.message).toHaveLength(4)
        expect(persisted.message.at(-1)).toMatchObject({ role: 'char', data: 'so how was that exam?' })
        expect(persisted.hypaV3Data.summaries[0].tags).toEqual(['exam'])
        expect(persisted.message.filter((message: any) => message.role === 'user')).toHaveLength(2)
        // The real server transaction enqueues only after the generated turn is durable.
        // Transport remains disabled in that server; drain via an injected local mock.
        const outboxDb = new Database(path.join(srv.cwd, 'save', 'risuai.db'))
        try {
            const pending = outboxDb.prepare('SELECT state, payload FROM push_outbox').all() as any[]
            expect(pending).toHaveLength(1); expect(pending[0].state).toBe('pending')
            expect(JSON.parse(pending[0].payload)).toMatchObject({ title: 'PocketRisu', body: 'New character message', url: '/?character=character&chat=chat' })
            let sends = 0
            const push = createPushService({ db: outboxDb, send: async () => { sends++ } })
            await push.drain(); await push.drain(); expect(sends).toBe(1)
        } finally { outboxDb.close() }
        await srv.crashAndRestart(); client = await createClient(srv.port, srv.password)
        await waitEvent('exam-followup', 'sent')
        expect(replies).toBe(1)
        // Replacing the target snapshot must disable old character policies.
        database.plugins = [{ name: 'Unsupported synthetic plugin' }]
        expect((await client.importBackup(encodeBackup([{ name: 'database.risudat', data: Buffer.from(utils.encodeRisuSaveLegacy(database)) }]))).ok).toBe(true)
        expect((await (await client.fetch('/api/proactivity')).json()).characters).toEqual([])
        expect((await client.fetch('/api/proactivity/character', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, policy }) })).status).toBe(200)
        expect((await schedule('unsupported', 'Exam follow-up')).status).toBe(201)
        await waitEvent('unsupported', 'pending', 'pre-request-retry')
        expect(decisions).toBe(2); expect(replies).toBe(1) // Preflight rejects before any provider call.
        database.plugins=[];failReply=true
        expect((await client.importBackup(encodeBackup([{name:'database.risudat',data:Buffer.from(utils.encodeRisuSaveLegacy(database))}]))).ok).toBe(true)
        await client.fetch('/api/proactivity/character',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:true,policy})})
        expect((await schedule('rate-limited','Follow up')).status).toBe(201)
        const failed=await waitEvent('rate-limited','uncertain')
        expect(failed).toMatchObject({reasonCode:'generation-failed',failureCode:'PROVIDER_HTTP_429'})
        expect(JSON.stringify(failed)).not.toContain('synthetic sensitive provider detail')
        const failedDb=new Database(path.join(srv.cwd,'save','risuai.db'))
        try { expect(failedDb.prepare('SELECT count(*) AS n FROM push_outbox').get()).toEqual({n:0}) } finally {failedDb.close()}
        const replyAttempts=replies
        await srv.crashAndRestart();client=await createClient(srv.port,srv.password)
        expect((await waitEvent('rate-limited','uncertain')).failureCode).toBe('PROVIDER_HTTP_429')
        expect(replies).toBe(replyAttempts)
        failReply=false;failDecision=true
        expect((await client.importBackup(encodeBackup([{name:'database.risudat',data:Buffer.from(utils.encodeRisuSaveLegacy(database))}]))).ok).toBe(true)
        await client.fetch('/api/proactivity/character',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:true,policy})})
        expect((await schedule('decision-error','Follow up')).status).toBe(201)
        const decisionError=await waitEvent('decision-error','failed')
        expect(decisionError).toMatchObject({reasonCode:'decision-failed',failureCode:'PROVIDER_HTTP_429',decisionAt:null})
        expect(decisionError.attempts[0]).toMatchObject({action:'error',reasonCode:'PROVIDER_HTTP_429',outcomeAt:expect.any(Number)})
        expect(JSON.stringify(decisionError)).not.toContain('private decision-provider payload')
        expect(replies).toBe(replyAttempts)
    } finally { await srv.cleanup(); await new Promise<void>(resolve => provider.close(() => resolve())) }
})
