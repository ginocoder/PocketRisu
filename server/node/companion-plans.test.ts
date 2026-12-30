import { test, expect } from 'vitest'
import Database from 'better-sqlite3'
const { createProactivity, DEFAULT_POLICY } = require('./proactivity.cjs')
const { ensureCompanionPlan, topicRepeated, sentMessageIds, interaction } = require('./companion-plans.cjs')
function fixture(extra: any = {}) {
    const db = new Database(':memory:'); db.exec('CREATE TABLE messages(id TEXT PRIMARY KEY, body TEXT)')
    const start = Date.parse('2026-11-20T18:00:00Z'); let time = start + 60000; let calls = 0
    const chat = { id:'t', message:[{role:'user',chatId:'u',data:'talk to you later',time:start},{role:'char',chatId:'bye',data:'later nerd',time:start+60000}] }
    const policy = { ...DEFAULT_POLICY, outreachProfile:'companion', quietStart:0, quietEnd:0, timezone:'UTC', inactivityMs:0, ...extra.policy }
    const args = { db, policy, now:()=>time, loadContext:async()=>({revision:'r1',active:false,lastActivityAt:chat.message[1].time,sentToday:0,unanswered:0,...extra.context}),
        decide:async()=>{calls++; return extra.decision ? extra.decision(time) : {action:'send',reason:'A casual Minecraft opinion fits this character.',reasonCode:'initiative',priority:'normal',intent:{category:'opinion',topic:'Minecraft spruce roofs'}}},
        pipeline:{kind:'shared-character-pipeline',generate:async()=>({messages:[{chatId:'p1',role:'char',data:'spruce roofs are underrated',time}]})},
        commit:({operationId,result}:any)=>db.prepare('INSERT INTO messages VALUES (?,?)').run(operationId,JSON.stringify(result)) }
    const service = createProactivity(args)
    const ensure = (random=()=>0.5) => ensureCompanionPlan({db,service,characterId:'c',chat,policy,now:time,random})
    return {db,chat,start,policy,args,service,ensure,calls:()=>calls,time:(n:number)=>{time=n},row:(id:string)=>db.prepare('SELECT * FROM proactive_events WHERE id=?').get(id) as any}
}
test('replacement receipts distinguish edits from new turns without storing message text',()=>{
    const f=fixture()
    try {
        const first=f.ensure();f.chat.message[1].data='another goodbye';const second=f.ensure()
        expect(JSON.parse(f.row(first.id).payload).replacement).toMatchObject({eventId:second.id,change:'character-text-edited'})
        f.chat.message.push({role:'user',chatId:'u2',data:'wait a second',time:f.start+61000},{role:'char',chatId:'c2',data:'what',time:f.start+62000})
        f.time(f.start+63000);const third=f.ensure()
        expect(JSON.parse(f.row(second.id).payload).replacement).toMatchObject({eventId:third.id,change:'new-user-turn'})
        expect(f.calls()).toBe(0)
    } finally {f.db.close()}
})
test('normal goodbye creates a stable, persisted varied window after the character reply', () => {
    const f=fixture()
    try {
        const plan=f.ensure(); const payload=JSON.parse(plan.payload)
        expect(payload.windowStart).toBe(f.start+31*60000)
        expect(plan.due_at).toBe(f.start+76*60000)
        expect(f.ensure(()=>0).due_at).toBe(plan.due_at)
        const copy=new Database(f.db.serialize())
        try { expect((copy.prepare('SELECT due_at FROM proactive_events').get() as any).due_at).toBe(plan.due_at) } finally {copy.close()}
        expect(f.calls()).toBe(0)
    } finally {f.db.close()}
})
test('fuzzy callback defers once without resetting its anchor then sends a genuine character message', async () => {
    let first=true
    const f=fixture({decision:(now:number)=>{if(first){first=false;return {action:'defer',nextCheckAt:now+30*60000,reason:'A little more time before reconnecting.',reasonCode:'timing',priority:'normal'}}return {action:'send',reason:'Share a casual opinion.',reasonCode:'initiative',priority:'normal',intent:{category:'opinion',topic:'Minecraft spruce roofs'}}}})
    f.chat.message[0].data='check back in a bit'
    try {
        const plan=f.ensure(()=>0); const payload=JSON.parse(plan.payload)
        expect(payload.anchorAt).toBe(f.start); expect(payload.anchorKind).toBe('fuzzy-request')
        f.time(f.start+10*60000); await f.service.tick(); expect(f.calls()).toBe(0)
        f.time(f.start+30*60000); await f.service.tick()
        expect(f.row(plan.id)).toMatchObject({status:'pending',reason_code:'model-deferred',deferrals:1,created_at:f.start+60000,scheduled_at:f.start+30*60000,decision_outcome_at:f.start+30*60000})
        expect(f.ensure(()=>0.99).due_at).toBe(f.start+60*60000)
        f.time(f.start+60*60000); await f.service.tick(); await f.service.tick()
        expect(f.row(plan.id).status).toBe('sent'); expect(f.calls()).toBe(2)
        expect(f.db.prepare('SELECT * FROM messages').all()).toHaveLength(1)
        f.chat.message.push({role:'char',chatId:'p1',data:'spruce roofs are underrated',time:f.start+60*60000})
        expect(f.ensure().id).toBe(plan.id) // Our own outreach is not another user interaction.
        expect(sentMessageIds(f.db,'c','t').has('p1')).toBe(true)
    } finally {f.db.close()}
})
test('cooldown shifts the same plan beyond its preferred window without inference or candidate spam', async () => {
    const f=fixture({context:{lastProactiveAt:Date.parse('2026-11-20T18:00:00Z')},policy:{cooldownMs:6*3600000}})
    try {
        const plan=f.ensure(()=>0); f.time(plan.due_at); await f.service.tick()
        expect(f.row(plan.id)).toMatchObject({status:'pending',reason_code:'cooldown',due_at:f.start+6*3600000})
        for(let n=0;n<20;n++){f.ensure();await f.service.tick()}
        expect(f.db.prepare('SELECT * FROM proactive_events').all()).toHaveLength(1); expect(f.calls()).toBe(0)
    } finally {f.db.close()}
})
test('bounds repeated casual skips instead of endlessly paying for retries', async () => {
    const f=fixture({policy:{maxDeferrals:1},decision:()=>({action:'skip',reason:'No suitable topic yet.',reasonCode:'no-suitable-topic',priority:'normal'})})
    try {const plan=f.ensure(()=>0);f.time(plan.due_at);await f.service.tick();f.time(f.row(plan.id).due_at);await f.service.tick();expect(f.row(plan.id)).toMatchObject({status:'blocked',reason_code:'deferral-limit'});expect(f.calls()).toBe(2)} finally {f.db.close()}
})
test('new completed interaction supersedes old plans; streaming or unanswered user turns create none', () => {
    const f=fixture()
    try {
        const old=f.ensure(); f.chat.message.push({role:'user',chatId:'u2',data:'actually one more thing',time:f.start+120000})
        expect(interaction(f.chat)).toBeNull(); expect(f.ensure()).toBeNull()
        f.chat.message.push({role:'char',chatId:'a2',data:'sure',time:f.start+180000});f.time(f.start+180000)
        expect(f.ensure().id).not.toBe(old.id);expect(f.row(old.id).reason_code).toBe('superseded-interaction')
        expect(interaction({...f.chat,isStreaming:true})).toBeNull()
    } finally {f.db.close()}
})
test('invalid/past deferrals fail closed and do not generate', async () => {
    const f=fixture({decision:(now:number)=>({action:'defer',nextCheckAt:now-1,reason:'later',priority:'normal'})})
    try {const p=f.ensure(()=>0);f.time(p.due_at);await f.service.tick();expect(f.row(p.id).reason_code).toBe('invalid-deferral-time');expect(f.db.prepare('SELECT * FROM messages').all()).toHaveLength(0)} finally {f.db.close()}
})
test('topic repetition check catches identical/near-identical recent intents',()=>{
    expect(topicRepeated({topic:'Minecraft spruce roofs'},[{topic:'Spruce roofs Minecraft'}])).toBe(true)
    expect(topicRepeated({topic:'New jazz album'},[{topic:'Minecraft spruce roofs'}])).toBe(false)
})
test('additive migration preserves old records and rollback snapshot has original schema',()=>{
    const db=new Database(':memory:')
    db.exec("CREATE TABLE proactive_events(id TEXT PRIMARY KEY,character_id TEXT NOT NULL,chat_id TEXT NOT NULL,due_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,status TEXT NOT NULL,reason_code TEXT,checkpoint TEXT,revision TEXT,updated_at INTEGER NOT NULL); INSERT INTO proactive_events VALUES('old','c','t',1,2,'declined','model-no-send',NULL,NULL,2)")
    const snapshot=db.serialize()
    try {
        createProactivity({db,loadContext:async()=>null,pipeline:null,decide:async()=>null,commit:()=>{}})
        expect(db.prepare("SELECT created_at,decision_outcome_at,status FROM proactive_events WHERE id='old'").get()).toEqual({created_at:null,decision_outcome_at:null,status:'declined'})
        const rollback=new Database(snapshot)
        try {expect(rollback.prepare('PRAGMA table_info(proactive_events)').all().some((c:any)=>c.name==='created_at')).toBe(false);expect((rollback.prepare('SELECT status FROM proactive_events').get() as any).status).toBe('declined')} finally {rollback.close()}
    } finally {db.close()}
})

test('waits for streaming to finish and anchors normal recontact to observed completion',()=>{
    const f=fixture()
    try {
        ;(f.chat as any).isStreaming=true;expect(f.ensure()).toBeNull()
        f.time(f.start+15*60000);(f.chat as any).isStreaming=false
        const p=f.ensure(()=>0),payload=JSON.parse(p.payload)
        expect(payload.anchorAt).toBe(f.start+15*60000)
        expect(p.due_at).toBe(f.start+45*60000)
        f.time(f.start+20*60000);expect(f.ensure(()=>0.9).due_at).toBe(p.due_at)
    } finally {f.db.close()}
})

test('Companion standing permission does not override quiet hours or unanswered outreach',async()=>{
    for(const scenario of [{policy:{quietStart:18,quietEnd:20},context:{},reason:'quiet-hours'},{policy:{},context:{unanswered:1},reason:'unanswered'}]) {
        const f=fixture(scenario)
        try {const p=f.ensure(()=>0);f.time(p.due_at);await f.service.tick();expect(f.row(p.id).reason_code).toBe(scenario.reason);expect(f.calls()).toBe(0)} finally {f.db.close()}
    }
})
test('explicit relative timing is anchored once and old idle history schedules forward without a burst',()=>{
    const f=fixture()
    try {
        f.chat.message[0].data='text me in 45 minutes'
        const p=f.ensure(()=>0);expect(p.due_at).toBe(f.start+45*60000)
        expect(JSON.parse(p.payload).anchorKind).toBe('relative-request')
        const second=fixture()
        try {second.time(second.start+3*86400000);const q=second.ensure(()=>0);expect(q.due_at).toBe(second.start+3*86400000+30*60000)} finally {second.db.close()}
    } finally {f.db.close()}
})

test('explicit no-contact remains a valid terminal refusal in Companion mode',async()=>{
    const f=fixture({decision:()=>({action:'skip',reason:'The user explicitly requested no further messages.',reasonCode:'explicit-no-contact',priority:'normal'})})
    try {const p=f.ensure(()=>0);f.time(p.due_at);await f.service.tick();expect(f.row(p.id).status).toBe('declined');expect(f.row(p.id).resolved_at).toBe(p.due_at);expect(f.ensure().id).toBe(p.id);expect(f.db.prepare('SELECT * FROM messages').all()).toHaveLength(0)} finally {f.db.close()}
})
test('quiet-hour retry uses actual timezone openings across both DST transitions',()=>{
    const {policyRetryAt}=require('./proactivity.cjs')
    const policy={...DEFAULT_POLICY,timezone:'America/Chicago',quietStart:0,quietEnd:2}
    expect(policyRetryAt({},policy,Date.parse('2026-11-01T06:30:00Z'),'quiet-hours')).toBe(Date.parse('2026-11-01T08:00:00Z'))
    expect(policyRetryAt({},policy,Date.parse('2026-03-08T07:30:00Z'),'quiet-hours')).toBe(Date.parse('2026-03-08T08:00:00Z'))
})
