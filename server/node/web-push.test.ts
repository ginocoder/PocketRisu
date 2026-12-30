import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { createECDH, randomBytes } from 'node:crypto'
import { runInNewContext } from 'node:vm'
const { createPushService, validateSubscription } = require('./web-push.cjs')
const subscription = (id = 'device') => ({
    endpoint: `https://web.push.apple.com/${id}`,
    keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url') },
})
const message = { messageId: 'message-1', characterId: 'character-1', chatId: 'chat-1', title: 'Private name', text: 'Private text' }

describe('durable Web Push delivery', () => {
    it('blocks arbitrary URLs and invalid keys before any outbound request', () => {
        for (const endpoint of ['http://web.push.apple.com/a', 'https://localhost/a', 'https://web.push.apple.com.evil.test/a', 'https://web.push.apple.com:444/a', 'https://user@web.push.apple.com/a']) {
            expect(() => validateSubscription({ ...subscription(), endpoint })).toThrow()
        }
        expect(() => validateSubscription({ ...subscription(), keys: { auth: 'a', p256dh: 'b' } })).toThrow()
    })
    it('deduplicates enqueue, hides previews by default, and survives service recreation', async () => {
        const db = new Database(':memory:'); const sent: any[] = []
        const send = async (sub: any, payload: string) => { sent.push({ sub, payload: JSON.parse(payload) }) }
        const service = createPushService({ db, send })
        service.subscribe(subscription()); service.subscribe(subscription('two'), true)
        db.transaction(() => { service.enqueue(message); service.enqueue(message) })()
        await createPushService({ db, send }).drain()
        expect(sent).toHaveLength(2)
        expect(sent[0].payload).toMatchObject({ title: 'PocketRisu', body: 'New character message' })
        expect(sent[1].payload).toMatchObject({ title: 'Private name', body: 'Private text' })
        expect(sent[0].payload.url).toBe('/?character=character-1&chat=chat-1')
        service.enqueue(message); await service.drain(); expect(sent).toHaveLength(2)
        expect(db.prepare('SELECT payload FROM push_outbox').all()).toEqual([{ payload: '{}' }, { payload: '{}' }])
        db.close()
    })
    it('removes multiline preview indentation without changing saved-message input or privacy defaults', async () => {
        const db = new Database(':memory:'); const sent: any[] = []
        const service = createPushService({ db, send: async (_sub: any, payload: string) => { sent.push(JSON.parse(payload)) } })
        const text = '  hey\r\n    how did it go?\r\n\r\n\t\u00a0\u2003\u3000still working on it?  '
        const original = { ...message, text }
        try {
            service.subscribe(subscription('preview'), true)
            service.subscribe(subscription('private'), false)
            service.enqueue(original); await service.drain()
            expect(sent[0].body).toBe('hey\nhow did it go?\n\nstill working on it?')
            expect(sent[1].body).toBe('New character message')
            expect(original.text).toBe(text)
            service.enqueue({ ...message, messageId:'long-preview', text:' '.repeat(300)+'actual text' })
            await service.drain(); expect(sent[2].body).toBe('actual text')
        } finally { db.close() }
    })
    it('removes expired devices and retries transient failures without regenerating messages', async () => {
        const db = new Database(':memory:'); let time = 1; let calls = 0
        const service = createPushService({ db, now: () => time, send: async (sub: any) => {
            calls++
            if (sub.endpoint.endsWith('/expired')) throw { statusCode: 410 }
            if (calls <= 2) throw { statusCode: 503 }
        } })
        service.subscribe(subscription('expired')); service.subscribe(subscription('retry'))
        service.enqueue(message); await service.drain()
        expect(service.devices()).toHaveLength(1); expect(calls).toBe(2)
        await service.drain(); expect(calls).toBe(2)
        time += 60_001; await service.drain(); expect(calls).toBe(3)
        await service.drain(); expect(calls).toBe(3)
        db.close()
    })
    it('expires old pending notifications after downtime without sending', async () => {
        const db = new Database(':memory:'); let time = 1000; let calls = 0
        const service = createPushService({ db, now: () => time, send: async () => { calls++ } })
        service.subscribe(subscription()); service.enqueue(message)
        time += 3600_001; await service.drain()
        expect(calls).toBe(0)
        expect(db.prepare('SELECT state, payload FROM push_outbox').get()).toEqual({ state: 'failed', payload: '{}' })
        db.close()
    })
    it('constructs encrypted standards-based VAPID requests entirely offline', () => {
        const webPush = require('web-push')
        const curve = createECDH('prime256v1'); curve.generateKeys()
        const device = { ...subscription(), keys: { p256dh: curve.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }
        const keys = webPush.generateVAPIDKeys()
        const request = webPush.generateRequestDetails(device, JSON.stringify(message), {
            vapidDetails: { subject: 'mailto:test@example.invalid', ...keys }, TTL: 3600,
        })
        expect(request.headers['Content-Encoding']).toBe('aes128gcm')
        expect(request.headers.Authorization).toMatch(/^vapid /)
        expect(request.body.toString()).not.toContain(message.text)
        expect(request.body.length).toBeGreaterThan(JSON.stringify(message).length)
    })
    it('rolls back notification enqueue with a failed message transaction', () => {
        const db = new Database(':memory:'); const service = createPushService({ db, send: async () => {} })
        service.subscribe(subscription())
        expect(() => db.transaction(() => { service.enqueue(message); throw Error('message commit failed') })()).toThrow()
        expect(db.prepare('SELECT * FROM push_outbox').all()).toEqual([])
        db.close()
    })
})

it('service worker displays push and opens a same-origin chat without inference', async () => {
    const handlers: Record<string, Function> = {}; const notifications: any[] = []; const opened: string[] = []
    runInNewContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), {
        URL, self: {
            location: { origin: 'https://risu.test' }, addEventListener: (type: string, handler: Function) => { handlers[type] = handler },
            registration: { showNotification: async (title: string, options: any) => { notifications.push({ title, options }) } },
            clients: { matchAll: async () => [], openWindow: async (url: string) => { opened.push(url) } },
        },
    })
    let pending: Promise<any>
    handlers.push({ data: { json: () => ({ title: 'PocketRisu', body: 'New character message', url: '/?character=c&chat=t', tag: 'm' }) }, waitUntil: (p: Promise<any>) => { pending = p } })
    await pending!
    expect(notifications[0].options.data.url).toBe('/?character=c&chat=t')
    handlers.notificationclick({ notification: { close() {}, data: notifications[0].options.data }, waitUntil: (p: Promise<any>) => { pending = p } })
    await pending!
    expect(opened).toEqual(['https://risu.test/?character=c&chat=t'])
    handlers.push({ data: { json: () => ({ url: 'https://evil.test/' }) }, waitUntil: (p: Promise<any>) => { pending = p } })
    await pending!
    expect(notifications[1].options.data.url).toBe('/')
})

it('notification click focuses a warm app and routes the exact chat by acknowledged message without reloading',async()=>{
    const handlers:Record<string,Function>={},calls:string[]=[]
    class Channel {
        port1:any={onmessage:null,close(){}}
        port2:any={ack:(value:any)=>this.port1.onmessage?.({data:value})}
    }
    const client={url:'https://risu.test/',focus:async()=>{calls.push('focus');return client},navigate:async()=>{throw Error('Warm app must not reload')},postMessage:(message:any,ports:any[])=>{calls.push(message.url);ports[0].ack({handled:true})}}
    runInNewContext(readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8'),{URL,MessageChannel:Channel,setTimeout,clearTimeout,self:{location:{origin:'https://risu.test'},addEventListener:(type:string,handler:Function)=>{handlers[type]=handler},clients:{matchAll:async()=>[client],openWindow:async()=>{throw Error('Must reuse warm client')}}}})
    let pending:Promise<any>
    for(const chat of ['first','second']) {
        handlers.notificationclick({notification:{close(){},data:{url:'/?character=c&chat='+chat}},waitUntil:(value:Promise<any>)=>{pending=value}});await pending!
    }
    expect(calls).toEqual(['focus','/?character=c&chat=first','focus','/?character=c&chat=second'])
})
it('notification click falls back when an old page cannot acknowledge routing',async()=>{
    const handlers:Record<string,Function>={},calls:string[]=[]
    class Channel {port1:any={close(){}};port2:any={}}
    const client={url:'https://risu.test/',focus:async()=>{calls.push('focus');return client},navigate:async(url:string)=>{calls.push(url);return client},postMessage:()=>{}}
    runInNewContext(readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8'),{URL,MessageChannel:Channel,setTimeout:(callback:Function)=>{queueMicrotask(()=>callback());return 1},clearTimeout(){},self:{location:{origin:'https://risu.test'},addEventListener:(type:string,handler:Function)=>{handlers[type]=handler},clients:{matchAll:async()=>[client],openWindow:async()=>{throw Error('Navigation should reuse client')}}}})
    let pending:Promise<any>;handlers.notificationclick({notification:{close(){},data:{url:'/?character=c&chat=t'}},waitUntil:(value:Promise<any>)=>{pending=value}});await pending!
    expect(calls).toEqual(['focus','https://risu.test/?character=c&chat=t','focus'])
})
it('notification click tries openWindow if focusing the acknowledged existing client fails',async()=>{
    const handlers:Record<string,Function>={},opened:string[]=[]
    class Channel {port1:any={onmessage:null,close(){}};port2:any={ack:()=>this.port1.onmessage({data:{handled:true}})}}
    const client={url:'https://risu.test/',focus:async()=>{throw Error('Focus denied')},postMessage:(_message:any,ports:any[])=>ports[0].ack()}
    runInNewContext(readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8'),{URL,MessageChannel:Channel,setTimeout,clearTimeout,self:{location:{origin:'https://risu.test'},addEventListener:(type:string,handler:Function)=>{handlers[type]=handler},clients:{matchAll:async()=>[client],openWindow:async(url:string)=>{opened.push(url)}}}})
    let pending:Promise<any>;handlers.notificationclick({notification:{close(){},data:{url:'/?character=c&chat=t'}},waitUntil:(value:Promise<any>)=>{pending=value}});await pending!
    expect(opened).toEqual(['https://risu.test/?character=c&chat=t'])
})
