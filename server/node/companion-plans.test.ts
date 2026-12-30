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

test.each([
    ['Check back at 4 PM', 240],
    ["Don't text me until 4 PM", 240],
    ['Text me in 30 minutes', 30],
    ["Don’t text me for a little while", 30],
    ["don't text me for 2 hours", 120],
] as const)('anchors %s to user time in Chicago', (data,minutes)=>{
    const f=fixture({policy:{timezone:'America/Chicago'}})
    try {
        f.chat.message[0].data=data
        expect(f.ensure().due_at).toBe(f.start+minutes*60000)
    } finally {f.db.close()}
})
test('one committed event advances the plan exactly once when two are allowed',async()=>{
    const f=fixture({policy:{unansweredLimit:2}})
    try {
        const p=f.ensure(); f.time(p.due_at);await f.service.tick()
        f.chat.message.push({role:'char',chatId:'p1',time:p.due_at,data:'hello'})
        const next=f.ensure()
        expect(next.id).not.toBe(p.id)
        expect(f.ensure(()=>0).id).toBe(next.id)
        expect(next.due_at).toBeGreaterThan(p.due_at)
    } finally { f.db.close() }
})

test('replacement, cancellation, indefinite pause and resumption use the latest instruction',async()=>{
    const f=fixture()
    const exchange=(data:string,n:number)=>{
        const time=f.start+n*60000
        f.chat.message.push({role:'user',chatId:'u'+n,time,data},{role:'char',chatId:'a'+n,time:time+1,data:'ok'})
        f.time(time+1)
        return f.ensure()
    }
    try {
        const first=exchange('text me in 2 hours',2)
        const second=exchange('check back at 8 pm, actually text me in 30 minutes',3)
        expect(second.due_at).toBe(f.start+33*60000)
        expect(f.row(first.id).status).toBe('cancelled')
        expect(exchange('cancel that check-in',4).reason_code).toBe('request-cancelled')
        expect(f.row(second.id).status).toBe('cancelled')
        const pause=exchange("I’ll text you when I’m ready",5)
        f.time(f.start+86400000*10);await f.service.tick()
        expect(f.ensure().id).toBe(pause.id);expect(f.calls()).toBe(0)
        expect(exchange("i'm back",15000).status).toBe('pending')
    } finally {f.db.close()}
})

test('short retries stop at the limit and a fresh cycle is sampled only once after a day',async()=>{
    const f=fixture({policy:{maxDeferrals:0},decision:()=>({action:'skip',reasonCode:'timing'})})
    try {
        const p=f.ensure();f.time(p.due_at);await f.service.tick()
        expect(f.ensure().reason_code).toBe('deferral-limit')
        f.time(p.due_at+86400000)
        const next=f.ensure()
        expect(next.id).not.toBe(p.id);expect(f.ensure().id).toBe(next.id)
        expect(f.calls()).toBe(1)
    } finally {f.db.close()}
})

test('commit order resets after a same-millisecond response and isolates other chats',()=>{
    const f=fixture()
    try {
        const {unansweredEvents}=require('./companion-plans.cjs')
        const at=f.start+60000
        const add=f.db.prepare("INSERT INTO proactive_events(id,character_id,chat_id,due_at,expires_at,status,updated_at,sent_message_ids) VALUES(?,'c',?,1,2,'sent',?,?)")
        add.run('a','t',at,'["p"]');add.run('b','other',at+1,'["q"]')
        f.chat.message.push({role:'char',chatId:'p',data:'hi',time:at})
        expect(unansweredEvents(f.db,'c',f.chat)).toHaveLength(1)
        f.chat.message.push({role:'user',chatId:'reply',data:'hello',time:at})
        expect(unansweredEvents(f.db,'c',f.chat)).toHaveLength(0)
    } finally {f.db.close()}
})

test('a scheduled instant survives timezone changes and intervening chat, but not an edited source',()=>{
    const f=fixture({policy:{timezone:'America/Chicago'}})
    try {
        f.chat.message[0].data='check back at 4 pm'
        const p=f.ensure()
        f.policy.timezone='America/New_York'
        expect(f.ensure().due_at).toBe(p.due_at)
        f.chat.message.push({role:'user',chatId:'u2',data:'thanks',time:f.start+120000},{role:'char',chatId:'a2',data:'ok',time:f.start+121000})
        f.time(f.start+122000)
        const next=f.ensure()
        expect(next.due_at).toBe(p.due_at)
        expect(f.row(p.id).status).toBe('cancelled')
        f.chat.message[0].data='never mind'
        const {opportunitySourceProblem}=require('./outreach-discovery.cjs')
        expect(opportunitySourceProblem(f.chat,JSON.parse(next.payload))).toBe('source-message-edited')
    } finally {f.db.close()}
})
test('a missed expired appointment returns to a single forward window without catch-up',async()=>{
    const f=fixture()
    try {
        f.chat.message[0].data='text me in 30 minutes'
        const p=f.ensure()
        f.time(p.expires_at+1);await f.service.tick()
        expect(f.row(p.id).status).toBe('expired')
        const next=f.ensure()
        expect(next.due_at).toBeGreaterThan(p.expires_at)
        expect(f.ensure().id).toBe(next.id);expect(f.calls()).toBe(0)
    } finally {f.db.close()}
})
test('a valid two-day deferral does not die at the original expiry',async()=>{
    const f=fixture({decision:(now:number)=>({action:'defer',nextCheckAt:now+2*86400000,reasonCode:'busy'})})
    try {
        const p=f.ensure();f.time(p.due_at);await f.service.tick()
        const next=f.ensure()
        expect(next.status).toBe('pending')
        expect(next.due_at).toBe(p.due_at+2*86400000)
        expect(next.expires_at).toBeGreaterThan(next.due_at)
    } finally {f.db.close()}
})

test('expiry cannot renew an interrupted paid attempt or failed commit',()=>{
    for (const [request,attempts] of [[1,0],[0,1]]) {
        const f=fixture()
        try {
            const p=f.ensure()
            f.db.prepare("UPDATE proactive_events SET status='expired',reason_code='expired-after-quiet-hours',request_started=?,commit_attempts=?").run(request,attempts)
            f.time(p.expires_at+86400000)
            expect(f.ensure().id).toBe(p.id)
            expect(f.db.prepare('SELECT id FROM proactive_events').all()).toHaveLength(1)
        } finally {f.db.close()}
    }
})

test('silence cannot justify re-asking for the same information under a different label',()=>{
    const {repeatsQuestion}=require('./companion-plans.cjs')
    const decision={intent:{category:'follow-up',topic:'Checking if the puzzle box or delivery ever showed up, since both seem to be missing.'},reason:'Two open questions from earlier messages remain unanswered.'}
    const contacts=[{unanswered:true,text:'did the puzzle box ever turn up?'},{unanswered:true,text:'any sign of that delivery yet?'}]
    expect(repeatsQuestion(decision,contacts)).toBe(true)
    expect(repeatsQuestion({...decision,reason:'A promised check before the deadline.'},contacts)).toBe(false)
    expect(repeatsQuestion({...decision,intent:{category:'question',topic:'What makes a good song?'}},contacts)).toBe(false)
    expect(repeatsQuestion(decision,contacts.map(c=>({...c,unanswered:false})))).toBe(false)
})
