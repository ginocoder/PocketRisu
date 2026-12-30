import {it,expect} from 'vitest'
import {readFile} from 'node:fs/promises'
import {spawnServer} from './helpers/spawnServer'
import {createClient} from './helpers/client'
import {encodeBackup} from './helpers/encode'
const utils=require('../../server/node/utils.cjs')
it('accepts attachment writes with the accepted root epoch and still rejects missing/stale epochs',async()=>{
    const server=await spawnServer({env:{POCKETRISU_HEADLESS_ENABLED:'true'}})
    try {
        const client=await createClient(server.port,server.password)
        const database=JSON.parse(await readFile(new URL('../fixtures/characters/synthetic-character.json',import.meta.url),'utf8'))
        expect((await client.importBackup(encodeBackup([{name:'database.risudat',data:Buffer.from(utils.encodeRisuSaveLegacy(database))}]))).ok).toBe(true)
        const key=(value:string)=>Buffer.from(value).toString('hex')
        const root=await client.fetch('/api/read',{headers:{'file-path':key('database/database.bin')}})
        const epoch=JSON.parse(root.headers.get('x-state-cursor')!).epoch;const original=Buffer.from(await root.arrayBuffer())
        const image={type:'image',ext:'png',name:'Synthetic image',width:1,height:1,data:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jucsAAAAASUVORK5CYII='}
        const write=(path:string,value:any,accepted?:string)=>client.fetch('/api/write',{method:'POST',headers:{'content-type':'application/octet-stream','file-path':key(path),...(accepted?{'x-state-epoch':accepted}:{})},body:Buffer.from(JSON.stringify(value))})
        for(const bad of [undefined,'stale']) {
            const response=await write('inlay/image',image,bad)
            expect(response.status).toBe(409);expect((await response.json()).code).toBe('STORE_EPOCH_CONFLICT')
        }
        expect((await write('inlay/image',image,epoch)).status).toBe(200)
        expect((await write('inlay_info/image',{type:'image',ext:'png',name:'Synthetic image',width:1,height:1},epoch)).status).toBe(200)
        expect((await write('inlay_meta/image',{charId:'character',chatId:'chat',createdAt:1,updatedAt:1},epoch)).status).toBe(200)
        const loaded=await(await client.fetch('/api/read',{headers:{'file-path':key('inlay/image')}})).json()
        expect(loaded.data).toBe(image.data)
        const stale=await client.fetch('/api/write',{method:'POST',headers:{'content-type':'application/octet-stream','file-path':key('database/database.bin'),'x-state-epoch':'stale'},body:original})
        expect(stale.status).toBe(409);expect((await stale.json()).code).toBe('STORE_EPOCH_CONFLICT')
    }finally{await server.cleanup()}
})
