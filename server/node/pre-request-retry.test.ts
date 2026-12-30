import {test,expect,vi} from 'vitest'
import Database from 'better-sqlite3'
const {createProactivity}=require('./proactivity.cjs')
const {createHeadlessHttp}=require('./headless-http.cjs')
function fixture(decide:any) {
    const db=new Database(':memory:');let time=Date.parse('2026-11-21T18:00Z')
    const generate=vi.fn(async()=>({messages:[]}))
    const args={db,tracksRequestBoundary:true,now:()=>time,policy:{quietStart:0,quietEnd:0},loadContext:async()=>({revision:'r1',active:false,lastActivityAt:0}),decide,pipeline:{kind:'shared-character-pipeline',generate},commit:()=>{}}
    const engine=createProactivity(args);engine.schedule({id:'e',characterId:'c',chatId:'t',dueAt:time,expiresAt:time+86400000})
    const row=()=>db.prepare("SELECT * FROM proactive_events WHERE id='e'").get() as any
    return {db,args,engine,row,generate,next:()=>{time=row().due_at},setTime:(value:number)=>{time=value},close:()=>db.close()}
}
test('local failures receive exactly two durable retries, including after reopening',async()=>{
    const decide=vi.fn(async()=>{throw Error('Local preparation failed with sensitive details')});const f=fixture(decide)
    try {
        await f.engine.tick();expect(f.row()).toMatchObject({status:'pending',reason_code:'pre-request-retry',pre_request_retries:1,request_started:0})
        await f.engine.tick();expect(decide).toHaveBeenCalledTimes(1)
        f.next();await createProactivity(f.args).tick();expect(f.row().pre_request_retries).toBe(2)
        f.next();await createProactivity(f.args).tick();expect(f.row()).toMatchObject({status:'failed',reason_code:'pre-request-retries-exhausted'})
        await f.engine.tick();expect(decide).toHaveBeenCalledTimes(3);expect(f.generate).not.toHaveBeenCalled()
    }finally{f.close()}
})
test('a local failure can recover, but a possibly paid failure is never retried',async()=>{
    let calls=0;const f=fixture(async({markRequestStarted}:any)=>{if(++calls<3)throw Error('local');markRequestStarted();throw Error('network completion unknown')})
    try {for(let i=0;i<3;i++){await f.engine.tick();f.next()}expect(f.row()).toMatchObject({status:'failed',reason_code:'decision-failed',request_started:1});await f.engine.tick();expect(calls).toBe(3)}finally{f.close()}
})
test('recovery after two local failures generates and commits only once',async()=>{
    let calls=0;const f=fixture(async({markRequestStarted}:any)=>{if(++calls<3)throw Error('local');markRequestStarted();return {send:true,reason:'A natural follow-up',priority:'normal'}})
    try {for(let i=0;i<3;i++){await f.engine.tick();f.next()}expect(f.row()).toMatchObject({status:'sent',failure_code:null,pre_request_retries:2,request_started:1});await f.engine.tick();expect(f.generate).toHaveBeenCalledOnce();expect(calls).toBe(3)}finally{f.close()}
})
test('quiet-hour delays do not reset the local retry count',async()=>{
    const f=fixture(async()=>{throw Error('local')})
    try {
        await f.engine.tick();f.engine.policy.quietStart=17;f.engine.policy.quietEnd=19
        f.next();await f.engine.tick();expect(f.row()).toMatchObject({reason_code:'quiet-hours',pre_request_retries:1})
        f.setTime(Date.parse('2026-11-21T19:00Z'));await f.engine.tick();expect(f.row()).toMatchObject({reason_code:'pre-request-retry',pre_request_retries:2})
    }finally{f.close()}
})
test('local context loading failures retry, but original expiry is not extended',async()=>{
    const f=fixture(vi.fn());f.args.loadContext=async()=>{throw Error('local cache unavailable')}
    try {
        await createProactivity(f.args).tick();expect(f.row().pre_request_retries).toBe(1)
        f.db.prepare('UPDATE proactive_events SET expires_at=due_at+1').run();f.next();await createProactivity(f.args).tick()
        expect(f.row()).toMatchObject({status:'expired',reason_code:'expired-before-pre-request-retry'})
    }finally{f.close()}
})
test('a crash before dispatch retries, while a crash after dispatch stays uncertain',async()=>{
    for(const marker of [0,1,null]) {
        const f=fixture(vi.fn())
        try {f.db.prepare("UPDATE proactive_events SET status='deciding',request_started=?").run(marker);await f.engine.tick();expect(f.row().status).toBe(marker===0?'pending':'uncertain')}finally{f.close()}
    }
})
test('durable marker failure prevents fetch; URL validation happens before marking',async()=>{
    const fetchImpl=vi.fn(),mark=vi.fn(()=>{throw Error('disk failed')})
    const transport=createHeadlessHttp({fetchImpl,onRequestStart:mark})
    await expect(transport.globalFetch('http://example.invalid')).rejects.toThrow('provider-url');expect(mark).not.toHaveBeenCalled()
    await expect(transport.globalFetch('https://example.invalid')).rejects.toThrow('disk failed');expect(fetchImpl).not.toHaveBeenCalled()
})
