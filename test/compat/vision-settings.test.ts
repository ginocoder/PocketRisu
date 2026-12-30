import { it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { spawnServer } from './helpers/spawnServer'
import { createClient } from './helpers/client'
it('authenticates and persists hot vision settings across a real disposable server restart', async () => {
    const srv = await spawnServer()
    try {
        let client = await createClient(srv.port, srv.password)
        expect((await fetch(`http://127.0.0.1:${srv.port}/api/image-observations/config`)).ok).toBe(false)
        const config = { enabled:true,endpoint:'http://127.0.0.1:1234/v1/chat/completions',model:'synthetic-vlm',key:'synthetic-secret',thinking:'true',maxTokens:4096,timeoutMs:300000 }
        const saved = await client.fetch('/api/image-observations/config', {method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(config)})
        expect(saved.status).toBe(200)
        await srv.crashAndRestart(); client=await createClient(srv.port,srv.password)
        const read = await (await client.fetch('/api/image-observations/config')).json()
        expect(read).toMatchObject({model:'synthetic-vlm',hasKey:true,thinking:'true',persistent:true})
        expect(JSON.stringify(read)).not.toContain('synthetic-secret')
        const stored = JSON.parse(await readFile(path.join(srv.cwd,'save','__vision_config.json'),'utf8'))
        expect(stored.POCKETRISU_VISION_KEY).toBe('synthetic-secret')
    } finally {await srv.cleanup()}
})
