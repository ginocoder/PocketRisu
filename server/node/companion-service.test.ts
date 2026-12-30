import { test, expect } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { createHeadlessCharacter } from '../../src/ts/headless/characterRuntime'
const { registerProactivity } = require('./proactive-service.cjs')
async function fixture(limit=3, routines=false, responseMode='normal') {
    const db=new Database(':memory:'); db.exec('CREATE TABLE history(body TEXT)')
    const database=JSON.parse(readFileSync(new URL('../../test/fixtures/characters/synthetic-character.json',import.meta.url),'utf8'))
    const base=Date.parse('2026-11-20T18:00:00Z'); let time=base+1000,revision=1,decisions=0,generations=0; let lastPacket:any, generationPacket:any
    database.customModels[0].url='https://decision.invalid/v1/chat/completions'; database.customModels[0].key='synthetic-key';database.requestRetrys=0
    const chat=database.characters[0].chats[0]; chat.message.at(-1).time=base; if(routines) chat.message.at(-1).data='I work every Monday from 09:00 to 17:00.'; chat.message.push({role:'char',data:'later nerd',chatId:'bye',time:base+1000,saying:'character'})
    const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone
    const realFetch=globalThis.fetch
    globalThis.fetch=(async(url:any,init:any)=>{
        expect(String(url)).toBe('https://decision.invalid/v1/chat/completions')
        const body=JSON.parse(init.body);expect(body.max_tokens).toBe(routines ? 768 : 512);lastPacket=body;decisions++
        const decision=decisions===1 ? {action:'defer',nextCheckAt:time+60000,reason:'Give the conversation a little breathing room.',reasonCode:'timing',priority:'normal'} : {action:'send',reason:'Share an opinion about spruce roofs.',reasonCode:'initiative',priority:'normal',intent:{category:'opinion',topic:'Minecraft spruce roofs'}}
        if(responseMode==='metadata-variant') {Object.assign(decision,{action:' SEND ',send:'true',priority:'urgent',reasonCode:'provider-extra-label',intent:{category:'check-in',topic:'How the day went'}});delete (decision as any).reason;}
        if(responseMode==='unknown-skip') Object.assign(decision,{action:'skip',reasonCode:'provider-extra-label'});
        if(responseMode==='null-intent') (decision as any).intent=null;
        if(responseMode==='alias-intent') Object.assign(decision,{action:'send',reason:'A natural check-in.',intent:{category:'Check_In',topic:'How the day went'}});
        if(routines) (decision as any).routineCandidates=[{sourceMessageId:chat.message.at(-2).chatId,quote:chat.message.at(-2).data,label:'Work',days:[1],start:'09:00',end:'17:00'}];
        if(responseMode==='rate-limit') return new Response(JSON.stringify({error:{message:'private provider payload'}}),{status:429})
        const content=responseMode==='fenced' ? '```json\n'+JSON.stringify(decision)+'\n```' : responseMode==='malformed' ? 'private malformed provider payload' : JSON.stringify(decision)
        return new Response(JSON.stringify({choices:[{finish_reason:responseMode==='truncated' ? 'length' : 'stop',message:{content}}]}))
    }) as typeof fetch
    const embedding:any={runEmbedding:async()=>{throw Error('Unexpected local model')},globalFetch:async()=>{throw Error('Unexpected embedding call')},makeHashedStorageKey:async()=>'',readPersistentJson:async()=>null,readPersistentJsonMany:async()=>new Map(),writePersistentJson:async()=>{}}
    const headless={validate:async()=>{},store:{discoveryTarget:async()=>'chat',prepare:async()=>({revision:String(revision),database:structuredClone(database)}),commit:async({result,validateState,markCommitted}:any)=>{
        db.transaction(()=>{validateState();db.prepare('INSERT INTO history VALUES(?)').run(JSON.stringify(result.chat));markCommitted()})()
        database.characters[0].chats[0]=result.chat;revision++
    }},generate:async({snapshot,initiation}:any)=>{
        generations++
        return createHeadlessCharacter({database:snapshot.database,characterId:'character',chatId:'chat',timezone,now:()=>time,embedding,encode:async(text:string)=>Array.from({length:Math.ceil(text.length/4)},(_,i)=>i),request:(async(arg:any)=>{generationPacket=arg;return {type:'success',result:'REPLY: spruce roofs are underrated',model:'deepseek-ai/DeepSeek-V3.2'}}) as any}).generate({initiation})
    }}
    const handlers=new Map<string,any>();const app:any={get:(p:string,f:any)=>handlers.set('GET '+p,f),put:(p:string,f:any)=>handlers.set('PUT '+p,f),post:(p:string,f:any)=>handlers.set('POST '+p,f),delete:(p:string,f:any)=>handlers.set('DELETE '+p,f)}
    const service=registerProactivity(app,{db,auth:async()=>true,activeSession:()=>true,headless,activity:{isActive:()=>false},now:()=>time,env:{POCKETRISU_HEADLESS_ENABLED:'true',POCKETRISU_PROACTIVE_ENABLED:'true'}})
    // Only explicit simulated ticks run; no wall-clock background evaluations.
    service.stop()
    const res:any={body:null,status(){return this},json(value:any){this.body=value}}
    await handlers.get('PUT /api/proactivity/:characterId')({params:{characterId:'character'},body:{enabled:true,policy:{routineSuggestions:routines,timezone,automaticDiscovery:true,outreachProfile:'companion',recontactMinMs:60000,recontactMaxMs:60000,inactivityMs:60000,quietStart:0,quietEnd:0,decisionLimit:limit,maxDeferrals:3}}},res)
    expect(res.body).toEqual({success:true})
    const event=()=>db.prepare('SELECT * FROM proactive_events').get() as any
    return {db,service,event,handlers,res,chat,headless,counts:()=>({decisions,generations}),packet:()=>lastPacket,generation:()=>generationPacket,time:(n:number)=>{time=n},close:()=>{globalThis.fetch=realFetch;db.close()}}
}
test('deferred companion opportunity stays scheduled, then uses the normal character pipeline with intent and audit timestamps',async()=>{
    const f=await fixture()
    try {
        await f.service.tick(); const created=f.event();expect(f.counts()).toEqual({decisions:0,generations:0})
        f.time(created.due_at);await f.service.tick();expect(f.event()).toMatchObject({status:'pending',reason_code:'model-deferred',deferrals:1})
        expect(f.event().decision_outcome_at).toBe(created.due_at)
        f.time(f.event().due_at);await f.service.tick()
        expect(f.event().status).toBe('sent');expect(f.counts()).toEqual({decisions:2,generations:1})
        expect(f.packet().messages[0].content).toContain('urgency');expect(f.packet().messages[0].content).toContain('at most 12 words and 100 characters')
        const request=JSON.stringify(f.generation().formated);expect(request).toContain('Minecraft spruce roofs');expect(request).toContain('Rin has dry humor')
        const saved=JSON.parse((f.db.prepare('SELECT body FROM history').get() as any).body)
        expect(saved.message.at(-1).data).toBe('spruce roofs are underrated');expect(saved.message.filter((m:any)=>m.role==='user')).toHaveLength(2)
        await f.service.tick();expect(f.counts().generations).toBe(1)
        await f.handlers.get('GET /api/proactivity/:characterId/events')({params:{characterId:'character'}},f.res)
        expect(f.res.body[0]).toMatchObject({createdAt:created.created_at,scheduledAt:created.scheduled_at,decisionAt:expect.any(Number),resolvedAt:expect.any(Number)})
    } finally {f.close()}
})
test('every deferred decision consumes daily budget; the next retry can be blocked before provider inference',async()=>{
    const f=await fixture(1)
    try {
        await f.service.tick();f.time(f.event().due_at);await f.service.tick()
        f.time(f.event().due_at);await f.service.tick()
        expect(f.event()).toMatchObject({status:'pending',reason_code:'decision-budget'})
        expect(f.counts()).toEqual({decisions:1,generations:0})
    } finally {f.close()}
})
test('availability settings persist, reject invalid replacement and release a held plan when removed',async()=>{
    const f=await fixture()
    try {
        const saved=()=>JSON.parse((f.db.prepare('SELECT policy FROM proactive_settings').get() as any).policy)
        const save=async(availability:any)=>f.handlers.get('PUT /api/proactivity/:characterId')({params:{characterId:'character'},body:{enabled:true,policy:{...saved(),availability}}},f.res)
        const rule={id:'work',label:'Work',kind:'weekly',days:[5],start:'09:00',end:'17:00'}
        await save([rule]);expect(saved().availability).toEqual([rule])
        await save([{...rule,start:'bad'}]);expect(f.res.body).toEqual({code:'INVALID_POLICY'});expect(saved().availability).toEqual([rule])
        await f.service.tick();const original=f.event()
        f.db.prepare("UPDATE proactive_events SET reason_code='availability',due_at=due_at+86400000").run()
        await save([]);expect(f.event().due_at).toBe(original.created_at);expect(f.event().scheduled_at).toBe(original.scheduled_at)
        expect(f.counts()).toEqual({decisions:0,generations:0})
    } finally {f.close()}
})
test('a repeated sent topic defers safely instead of generating another copy',async()=>{
    const f=await fixture()
    try {
        await f.service.tick();f.time(f.event().due_at);await f.service.tick()
        const original=f.event(), due=original.due_at
        f.db.prepare("INSERT INTO proactive_events(id,character_id,chat_id,due_at,expires_at,status,updated_at,decision) VALUES('old-contact','character','chat',?,?,'sent',?,?)").run(due-86400000,due+86400000,due-8*3600000,JSON.stringify({intent:{category:'opinion',topic:'Minecraft spruce roofs'}}))
        f.time(due);await f.service.tick()
        expect(f.db.prepare('SELECT status,reason_code,deferrals,due_at FROM proactive_events WHERE id=?').get(original.id)).toEqual({status:'pending',reason_code:'model-deferred',deferrals:2,due_at:due+15*60000})
        expect(f.counts()).toEqual({decisions:2,generations:0})
        expect(JSON.parse((f.db.prepare('SELECT decision FROM proactive_events WHERE id=?').get(original.id) as any).decision).reasonCode).toBe('repetition')
    } finally {f.close()}
})
test('saving unchanged settings preserves timing; disabling discovery cancels pending automatic plans and re-enabling creates a fresh one',async()=>{
    const f=await fixture()
    try {
        await f.service.tick();const original=f.event()
        const policy=()=>JSON.parse((f.db.prepare('SELECT policy FROM proactive_settings').get() as any).policy)
        const save=async(p:any)=>f.handlers.get('PUT /api/proactivity/:characterId')({params:{characterId:'character'},body:{enabled:true,policy:p}},f.res)
        const initial=policy();await save(initial);await f.service.tick()
        expect(f.db.prepare('SELECT COUNT(*) AS count FROM proactive_events').get()).toEqual({count:1})
        expect(f.event().due_at).toBe(original.due_at);expect(policy().planRevision).toBe(initial.planRevision)
        await save({...initial,automaticDiscovery:false})
        expect(f.event()).toMatchObject({status:'cancelled',reason_code:'policy-changed'})
        await save({...initial,automaticDiscovery:true});await f.service.tick()
        const pending=f.db.prepare("SELECT * FROM proactive_events WHERE status='pending'").all() as any[]
        expect(pending).toHaveLength(1);expect(pending[0].id).not.toBe(original.id)
        expect(f.counts()).toEqual({decisions:0,generations:0})
    } finally {f.close()}
})

test('routine extraction shares one decision call; stale evidence cannot be confirmed and valid review persists',async()=>{
    const f=await fixture(3,true)
    try {
        await f.service.tick();f.time(f.event().due_at);await f.service.tick()
        expect(f.counts()).toEqual({decisions:1,generations:0})
        expect(f.packet().messages[0].content).toContain('routineCandidates')
        await f.handlers.get('GET /api/proactivity/:characterId/routines')({params:{characterId:'character'}},f.res)
        expect(f.res.body).toHaveLength(1);const candidate=f.res.body[0]
        const policy=JSON.parse((f.db.prepare('SELECT policy FROM proactive_settings').get() as any).policy)
        expect(policy.availability).toEqual([])
        const save=()=>f.handlers.get('PUT /api/proactivity/:characterId')({params:{characterId:'character'},body:{enabled:true,policy:{...policy,availability:[candidate.rule]}}},f.res)
        const source=f.chat.message.at(-2),original=source.data;source.data='Schedule changed.'
        await save();expect(f.res.body).toEqual({code:'INVALID_POLICY'})
        source.data=original;await save();expect(f.res.body).toEqual({success:true})
        expect(JSON.parse((f.db.prepare('SELECT policy FROM proactive_settings').get() as any).policy).availability).toEqual([candidate.rule])
        await f.handlers.get('GET /api/proactivity/:characterId/routines')({params:{characterId:'character'}},f.res);expect(f.res.body).toEqual([])
    }finally{f.close()}
})

for(const [mode,code] of [['rate-limit','PROVIDER_HTTP_429'],['malformed','DECISION_INVALID_JSON'],['truncated','DECISION_OUTPUT_TRUNCATED']]) test(`decision ${mode} records safe error and completion without generation/retry`,async()=>{
    const f=await fixture(3,false,mode)
    try {
        await f.service.tick();f.time(f.event().due_at);await f.service.tick()
        expect(f.event()).toMatchObject({status:'failed',reason_code:'decision-failed',failure_code:code,decision_outcome_at:null,request_started:1,pre_request_retries:0})
        const attempt=f.db.prepare('SELECT outcome_at,action,reason_code FROM proactive_decisions').get() as any
        expect(attempt).toMatchObject({action:'error',reason_code:code,outcome_at:expect.any(Number)})
        expect(JSON.stringify(f.event())).not.toContain('private provider payload')
        await f.service.tick();expect(f.counts()).toEqual({decisions:1,generations:0})
    }finally{f.close()}
})
test('whole-response JSON fences retain valid deferral instead of failing',async()=>{
    const f=await fixture(3,false,'fenced')
    try {await f.service.tick();f.time(f.event().due_at);await f.service.tick();expect(f.event()).toMatchObject({status:'pending',reason_code:'model-deferred'});expect(f.counts()).toEqual({decisions:1,generations:0})}finally{f.close()}
})

test('two local preflight retries do not consume decision-call budget',async()=>{
    const f=await fixture(1)
    const original=f.headless.validate
    try {
        f.headless.validate=async()=>{throw Error('Local setup failed')}
        await f.service.tick();f.time(f.event().due_at);await f.service.tick()
        expect(f.event()).toMatchObject({reason_code:'pre-request-retry',pre_request_retries:1,request_started:0})
        f.time(f.event().due_at);await f.service.tick();expect(f.event().pre_request_retries).toBe(2)
        f.headless.validate=original;f.time(f.event().due_at);await f.service.tick()
        expect(f.counts()).toEqual({decisions:1,generations:0});expect(f.event().reason_code).toBe('model-deferred')
        expect(f.db.prepare('SELECT provider_started FROM proactive_decisions ORDER BY id').all()).toEqual([{provider_started:0},{provider_started:0},{provider_started:1}])
        f.time(f.event().due_at);await f.service.tick();expect(f.event().reason_code).toBe('decision-budget');expect(f.counts().decisions).toBe(1)
    }finally{f.close()}
})

test('null intent on defer does not waste a paid check or trigger another request',async()=>{
    const f=await fixture(3,false,'null-intent')
    try {await f.service.tick();f.time(f.event().due_at);await f.service.tick();expect(f.event()).toMatchObject({status:'pending',reason_code:'model-deferred',failure_code:null});expect(JSON.parse(f.event().decision).intent).toBeUndefined();expect(f.counts()).toEqual({decisions:1,generations:0})}finally{f.close()}
})
test('recognized intent category variant sends through normal generation in one decision call',async()=>{
    const f=await fixture(3,false,'alias-intent')
    try {await f.service.tick();f.time(f.event().due_at);await f.service.tick();expect(f.event().status).toBe('sent');expect(JSON.parse(f.event().decision).intent).toEqual({category:'check-in',topic:'How the day went'});expect(JSON.stringify(f.generation().formated)).toContain('How the day went');expect(f.counts()).toEqual({decisions:1,generations:1})}finally{f.close()}
})

test('clear send with imperfect optional metadata uses the existing response and generates once',async()=>{
    const f=await fixture(3,false,'metadata-variant')
    try {
        await f.service.tick();f.time(f.event().due_at);await f.service.tick()
        expect(f.event()).toMatchObject({status:'sent',failure_code:null})
        const decision=JSON.parse(f.event().decision)
        expect(decision).toMatchObject({send:true,priority:'normal',reason:'Reason omitted by model.'})
        expect(decision.normalizations).toContain('priority-defaulted')
        expect(JSON.stringify(f.generation().formated)).not.toContain('Reason omitted by model.')
        expect(f.counts()).toEqual({decisions:1,generations:1})
        await f.service.tick();expect(f.counts().generations).toBe(1)
    }finally{f.close()}
})

test('unknown optional classification cannot turn an explicit skip into more outreach',async()=>{
    const f=await fixture(3,false,'unknown-skip')
    try {await f.service.tick();f.time(f.event().due_at);await f.service.tick();expect(f.event()).toMatchObject({status:'declined',deferrals:0});expect(JSON.parse(f.event().decision).reasonCode).toBe('unclassified-skip');await f.service.tick();expect(f.counts()).toEqual({decisions:1,generations:0})}finally{f.close()}
})
