import {test,expect,vi} from 'vitest'
const shared=vi.hoisted(()=>({realStorage:null as any}))
vi.mock('src/ts/globalApi.svelte',()=>({forageStorage:shared}))
vi.mock('src/ts/util',()=>({asBuffer:(value:any)=>value,checkPersonaBinded:()=>null}))
vi.mock('src/ts/storage/database.svelte',()=>({getDatabase:()=>({characters:[]}),getCurrentCharacter:()=>null,getCurrentChat:()=>null,normalizeChat:(chat:any)=>chat}))
vi.mock('src/ts/alert',()=>({alertInput:vi.fn(),waitAlert:vi.fn(),notifyError:vi.fn()}))
vi.mock('src/ts/storage/risuSave',()=>({decodeRisuSave:vi.fn(),encodeRisuSaveLegacy:vi.fn()}))
import {NodeStorage} from '../../../storage/nodeStorage'
import {setInlayAsset,__resetInlayStorageForTest} from '../inlays'

test('image bytes, sidecar and metadata all use the main session epoch; real stale conflicts still propagate',async()=>{
    let epoch='root-a'
    const writes:any[]=[]
    const fetchMock=vi.fn(async(path:any,init:any)=>{
        if(String(path)==='/api/read') {
            const key=Buffer.from(init.headers.get('file-path'),'hex').toString()
            return key==='database/database.bin' ? new Response('synthetic',{headers:{'x-state-cursor':JSON.stringify({epoch})}}) : new Response('',{status:404})
        }
        if(String(path)==='/api/write') {
            writes.push(init)
            return init.headers.get('x-state-epoch')===epoch ? new Response('{}') : new Response(JSON.stringify({error:'Server state changed; reload before saving',code:'STORE_EPOCH_CONFLICT'}),{status:409})
        }
        throw Error('Unexpected route '+path)
    })
    const storage=new NodeStorage(fetchMock as any)
    vi.spyOn(storage as any,'checkAuth').mockResolvedValue(undefined)
    vi.spyOn(storage,'createAuth').mockResolvedValue('synthetic-token')
    shared.realStorage=storage;__resetInlayStorageForTest()
    const asset:any={data:'data:image/png;base64,aGVsbG8=',type:'image',ext:'png',name:'fixture',height:1,width:1}
    try {
        await storage.getItem('database/database.bin')
        await setInlayAsset('fixture-one',asset)
        expect(writes).toHaveLength(3)
        expect(writes.map(init=>Buffer.from(init.headers.get('file-path'),'hex').toString())).toEqual(['inlay/fixture-one','inlay_info/fixture-one','inlay_meta/fixture-one'])
        expect(writes.every(init=>init.headers.get('x-state-epoch')==='root-a')).toBe(true)
        epoch='root-b'
        await expect(setInlayAsset('fixture-two',asset)).rejects.toMatchObject({code:'STORE_EPOCH_CONFLICT'})
        await storage.getItem('database/database.bin')
        await setInlayAsset('fixture-three',asset)
        expect(writes.slice(-3).every(init=>init.headers.get('x-state-epoch')==='root-b')).toBe(true)
    }finally{shared.realStorage=null;__resetInlayStorageForTest();vi.restoreAllMocks()}
})
