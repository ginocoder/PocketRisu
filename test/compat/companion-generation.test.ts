import { it, expect } from 'vitest'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { spawnServer } from './helpers/spawnServer'
import { createClient } from './helpers/client'
import { encodeBackup } from './helpers/encode'
const utils=require('../../server/node/utils.cjs')
it('persists a busy-period block across restart then defers and sends through the actual server pipeline with simulated time and survives a crash without duplicate outreach',async()=>{
    const folder=await mkdtemp(path.join(tmpdir(),'companion-clock-'));const clock=path.join(folder,'now');const preload=path.join(folder,'clock.cjs')
    const base=Date.parse('2026-11-20T18:00:00Z');let time=base,decisions=0,replies=0,wire:any,decisionWire:any,routineSourceId:string
    await writeFile(clock,String(time));await writeFile(preload,"const fs=require('node:fs');Date.now=()=>Number(fs.readFileSync(process.env.POCKETRISU_TEST_CLOCK_PATH,'utf8'));\n")
    const provider=createServer(async(req,res)=>{
        let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);let content
        if(body.max_tokens===768){decisionWire=body;decisions++;content=JSON.stringify(decisions===1 ? {action:'defer',nextCheckAt:time+60000,intent:null,reason:'A short pause is natural.',reasonCode:'TIMING',priority:'NORMAL',routineCandidates:[{sourceMessageId:routineSourceId,quote:'I work every Monday from 09:00 to 17:00.',label:'Work',days:[1],start:'09:00',end:'17:00'}]} : {action:' SEND ',send:'true',reason:'Share a new building opinion.',reasonCode:'custom-provider-label',priority:'urgent',intent:{category:'Opinion',topic:decisions===2?'Minecraft spruce roofs':'favourite arcade cabinet'}})}
        else {replies++;wire=body;content=replies===1?'REPLY: spruce roofs are underrated':'REPLY: pinball wins'}
        res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content}}]}))
    })
    await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve))
    const srv=await spawnServer({env:{NODE_OPTIONS:'--require='+preload,POCKETRISU_TEST_CLOCK_PATH:clock,POCKETRISU_HEADLESS_ENABLED:'true',POCKETRISU_PROACTIVE_ENABLED:'true',POCKETRISU_TEST_ALLOW_LOOPBACK_INFERENCE:'true',POCKETRISU_TEST_SCHEDULER_MS:'50'}})
    try {
        let client=await createClient(srv.port,srv.password)
        const database=JSON.parse(await readFile(new URL('../fixtures/characters/synthetic-character.json',import.meta.url),'utf8'))
        database.customModels[0].url=`http://127.0.0.1:${(provider.address() as any).port}/v1/chat/completions`;database.customModels[0].key='synthetic-key';database.requestRetrys=0
        const chat=database.characters[0].chats[0];chat.message.at(-1).time=base-2000;chat.message.at(-1).data='I work every Monday from 09:00 to 17:00.';routineSourceId=chat.message.at(-1).chatId;chat.message.push({role:'char',chatId:'bye',data:'later nerd',time:base-1000,saying:'character'})
        expect((await client.importBackup(encodeBackup([{name:'database.risudat',data:Buffer.from(utils.encodeRisuSaveLegacy(database))}]))).ok).toBe(true)
        const policy={routineSuggestions:true,availability:[{id:'class',label:'Class',kind:'dated',startAt:base,endAt:base+120000}],outreachProfile:'companion',automaticDiscovery:true,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,quietStart:0,quietEnd:0,inactivityMs:60000,recontactMinMs:60000,recontactMaxMs:60000,decisionLimit:6,dailyLimit:5,unansweredLimit:2,cooldownMs:60000}
        expect((await client.fetch('/api/proactivity/character',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:true,policy})})).status).toBe(200)
        const wait=async(predicate:(event:any)=>boolean)=>{
            const end=Date.now()+10000;let event:any
            do {event=(await(await client.fetch('/api/proactivity/character/events')).json()).find(predicate);if(event)return event;await new Promise(resolve=>setTimeout(resolve,25))}while(Date.now()<end)
            throw Error('Unexpected synthetic event: '+JSON.stringify(event))
        }
        const planned=await wait(event=>event.status==='pending');expect(planned.createdAt).toBe(base);expect(planned.scheduledAt).toBe(base+60000)
        time=base+60000;await writeFile(clock,String(time));const blocked=await wait(event=>event.reasonCode==='availability')
        expect(blocked.dueAt).toBe(base+120000);expect(decisions).toBe(0);expect(replies).toBe(0)
        await srv.crashAndRestart();client=await createClient(srv.port,srv.password)
        expect((await(await client.fetch('/api/proactivity')).json()).characters[0].policy.availability).toEqual(policy.availability)
        await wait(event=>event.reasonCode==='availability');expect(decisions).toBe(0)
        time=base+120000;await writeFile(clock,String(time));const deferred=await wait(event=>event.reasonCode==='model-deferred')
        expect(deferred.decisionAt).toBe(time);expect(deferred.dueAt).toBe(base+180000);expect(deferred.attempts).toHaveLength(1);expect(JSON.parse(deferred.decision).intent).toBeUndefined()
        const suggestions=await(await client.fetch('/api/proactivity/character/routines')).json()
        expect(suggestions).toHaveLength(1);expect(suggestions[0].sourceMessageId).toBe(routineSourceId)
        expect((await client.fetch('/api/proactivity/character',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:true,policy:{...policy,availability:[...policy.availability,suggestions[0].rule]}})})).status).toBe(200)
        expect(await(await client.fetch('/api/proactivity/character/routines')).json()).toEqual([])
        const inspection='/api/proactivity/character/events/'+deferred.id+'/prompts'
        expect(await(await client.fetch(inspection)).json()).toBeNull()
        expect((await client.fetch(inspection,{method:'POST'})).status).toBe(200)
        time=base+180000;await writeFile(clock,String(time));const sent=await wait(event=>event.status==='sent')
        expect(sent.createdAt).toBe(base);expect(sent.scheduledAt).toBe(base+60000);expect(sent.decisionAt).toBe(time);expect(sent.resolvedAt).toBe(time);expect(sent.attempts).toHaveLength(2);expect(JSON.parse(sent.decision).intent.category).toBe('opinion');expect(JSON.parse(sent.decision).priority).toBe('normal');expect(JSON.parse(sent.decision).normalizations).toContain('priority-defaulted')
        expect(JSON.stringify(wire.messages)).toContain('Minecraft spruce roofs');expect(JSON.stringify(wire.messages)).toContain('Rin has dry humor')
        const capture=await(await client.fetch(inspection)).json()
        expect(capture.decision).toEqual(decisionWire.messages)
        expect(capture.generation).toEqual(wire.messages)
        expect(JSON.stringify(capture)).not.toContain('synthetic-key')
        const readChat=async()=>{
            const response=await client.fetch('/api/chat-content/character/0',{headers:{'x-chat-id':'chat'}})
            expect(response.status).toBe(200)
            return utils.decodeRisuSave(Buffer.from(await response.arrayBuffer()))
        }
        const persisted=await readChat();expect(persisted.message.at(-1).data).toBe('spruce roofs are underrated');expect(persisted.message.filter((message:any)=>message.role==='user')).toHaveLength(2)
        expect(persisted.message.at(-1)).toMatchObject({proactive:true,time})
        const second=await wait(event=>event.status==='pending' && event.id!==sent.id)
        await srv.crashAndRestart();client=await createClient(srv.port,srv.password)
        expect(await(await client.fetch(inspection)).json()).toBeNull()
        expect((await wait(event=>event.id===second.id)).dueAt).toBe(second.dueAt)
        expect((await readChat()).message).toEqual(persisted.message);expect(decisions).toBe(2);expect(replies).toBe(1)
        time=second.dueAt;await writeFile(clock,String(time))
        await wait(event=>event.id===second.id && event.status==='sent')
        const completed=JSON.parse(decisionWire.messages[1].content).completedContacts
        expect(completed).toEqual([{speaker:'character',unanswered:true,localTime:expect.any(String),text:'spruce roofs are underrated'}])
        expect(wire.messages.map((m:any)=>m.content).join(' ')).toContain(JSON.stringify(completed))
        const two=await readChat()
        expect(two.message.at(-1)).toMatchObject({proactive:true,time,data:'pinball wins'})
        expect(two.message.filter((m:any)=>m.proactive)).toHaveLength(2)
        expect(wire.messages.map((m:any)=>m.content).join(' ')).toContain('"unanswered":1')
        await srv.crashAndRestart();client=await createClient(srv.port,srv.password)
        time+=600000;await writeFile(clock,String(time));client=await createClient(srv.port,srv.password)
        await new Promise(resolve=>setTimeout(resolve,300))
        expect((await readChat()).message).toEqual(two.message)
        expect(await(await client.fetch('/api/proactivity/character/events')).json()).toHaveLength(2)
        expect(decisions).toBe(3);expect(replies).toBe(2)
    } finally {await srv.cleanup();await new Promise<void>(resolve=>provider.close(()=>resolve()));await rm(folder,{recursive:true,force:true})}
})
