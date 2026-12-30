import { test, expect } from 'vitest'
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
const { registerImageObservations } = require('./image-observations.cjs')
test('persists vision config outside chat database without returning keys, validates before replacing', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'vision-settings-')); const file = path.join(folder, 'config.json'); const db = new Database(':memory:')
    const handlers = new Map<string, any>(); const app = { get: (p: string, f: any) => handlers.set('GET '+p,f), post: (p: string,f: any) => handlers.set('POST '+p,f), put: (p:string,f:any)=>handlers.set('PUT '+p,f) }
    let body: any, status = 200
    const res = { setHeader: () => {}, json: (b:any) => { body=b }, status: (n:number) => { status=n; return res } }
    let authorized = true
    const options = { db, auth: async (_req: any, response: any) => { if (authorized) return true; response.status(401).json({code:'UNAUTHORIZED'}); return false }, configFile:file, env:{ POCKETRISU_VISION_ENABLE_THINKING:'true' } }
    try {
        const runtime = registerImageObservations(app, options)
        const initialRevision = runtime.revision()
        await handlers.get('GET /api/image-observations/cache-version')({},res)
        const initialCacheVersion = body.version
        expect(typeof initialCacheVersion).toBe('string')
        const config = { enabled:true, endpoint:'http://127.0.0.1:1234/v1/chat/completions', model:'fixture', key:'synthetic-secret', thinking:'default', maxTokens:1024, timeoutMs:300000 }
        await handlers.get('PUT /api/image-observations/config')({body:config},res)
        expect(body).toEqual({ok:true}); expect(runtime.revision()).not.toBe(initialRevision); expect(statSync(file).mode & 0o777).toBe(0o600)
        await handlers.get('GET /api/image-observations/cache-version')({},res)
        const beforeRestart = body.version
        expect(beforeRestart).not.toBe(initialCacheVersion)
        registerImageObservations(app, options)
        await handlers.get('GET /api/image-observations/cache-version')({},res)
        expect(body.version).not.toBe(beforeRestart)
        await handlers.get('GET /api/image-observations/config')({},res)
        expect(body).toMatchObject({model:'fixture',hasKey:true,thinking:'default'})
        expect(JSON.stringify(body)).not.toContain('synthetic-secret')
        await handlers.get('GET /api/image-observations/cache-version')({},res)
        const savedCacheVersion = body.version
        expect(savedCacheVersion).not.toBe(initialCacheVersion)
        expect(JSON.stringify(body)).not.toContain('synthetic-secret')
        const prior = readFileSync(file,'utf8')
        await handlers.get('PUT /api/image-observations/config')({body:{...config,endpoint:'http://remote.invalid/completions'}},res)
        expect(status).toBe(400); expect(readFileSync(file,'utf8')).toBe(prior)
        await handlers.get('GET /api/image-observations/cache-version')({},res)
        expect(body.version).toBe(savedCacheVersion)
        await handlers.get('PUT /api/image-observations/config')({body:{...config,key:'',clearKey:true}},res)
        expect(JSON.parse(readFileSync(file,'utf8')).POCKETRISU_VISION_KEY).toBe('')
        authorized = false
        await handlers.get('GET /api/image-observations/config')({},res)
        expect(status).toBe(401); expect(body).toEqual({code:'UNAUTHORIZED'})
        await handlers.get('GET /api/image-observations/cache-version')({},res)
        expect(status).toBe(401); expect(body).toEqual({code:'UNAUTHORIZED'})
        const protectedFile = readFileSync(file,'utf8')
        await handlers.get('PUT /api/image-observations/config')({body:config},res)
        expect(readFileSync(file,'utf8')).toBe(protectedFile)
    } finally { db.close(); rmSync(folder,{recursive:true,force:true}) }
})
