import {test,expect} from 'vitest'
const {evidence,generationContext}=require('./outreach-context.cjs')
const {directive}=require('./contact-timing.cjs')
const {stampOutreach}=require('./outreach-insertion.cjs')
const time=Date.parse('2026-11-20T18:00:00Z')
const zone='America/Chicago'
test('the same plan stays attached to the speaker and a passed window is never proof of completion',()=>{
    for(const role of ['char','user']){
        const m={role,time,data:"I'll play chess at 4 PM for 1 hour."}
        for(const [hours,plannedWindow] of [[2,'upcoming'],[4,'within planned interval'],[6,'past planned interval']] as const){
            const facts=evidence(m,time+hours*3600000,zone)
            expect(facts).toMatchObject({planSubject:role==='char'?'character':'user',plannedWindow,minutesAgo:60*hours})
            const initiation=generationContext({message:[m]},{intent:{topic:'chess'},reason:'assistant rationale'}, {},time+hours*3600000,zone,0)
            expect(initiation.recentTurns).toEqual([facts])
            expect(JSON.stringify(initiation)).not.toContain('assistant rationale')
        }
    }
    const read=(data:string)=>evidence({role:'char',time,data},time,zone)
    expect(read("We'll play chess").planSubject).toBe('speaker and unspecified others')
    expect(read("She'll play chess").planSubject).toMatch(/third party/)
    for(const data of ['We could play chess','Shall we play?',"I'll play if I can",'“I will play”']) expect(read(data).planSubject).toBeUndefined()
    expect(evidence({role:'user'},time,zone).localTime).toBeNull()
})
test('civil time follows DST gaps, folds and midnight; a promise or a quote is not a request',()=>{
    const cue=(data:string,iso:string)=>directive({role:'user',data,time:Date.parse(iso)},zone)
    expect(cue('check back at 2:30 AM','2026-03-08T06:00Z').at).toBe(Date.parse('2026-03-08T08:30Z'))
    expect(cue('check back at 1:30 AM','2026-11-01T06:45Z').at).toBe(Date.parse('2026-11-01T07:30Z'))
    expect(cue('text me at 00:15','2026-11-20T18:00Z').at).toBe(Date.parse('2026-11-21T06:15Z'))
    for(const text of ['She said "text me in 30 minutes"', 'check back at 25:00', "I'll text you in 10 minutes", 'if bored text me at 4 pm']) expect(cue(text,'2026-11-20T18:00Z')).toBeNull()
})
test('recovered outputs use storage time in both clones without changing older messages',()=>{
    const output={role:'char',chatId:'new',data:'hey',time:time-300000}
    const older={...output,chatId:'old'}
    const result={chat:{message:[older,{...output}]},messages:[{...output}]}
    stampOutreach(result,time)
    expect(result.messages[0]).toEqual({...output,time,proactive:true})
    expect(result.chat.message[1]).toEqual(result.messages[0])
    expect(older.time).toBe(time-300000)
})

const {contactHistory,occasion}=require('./outreach-context.cjs')
test('old sent IDs and new flags are linked across the time cutoff, without restoring deleted or disabled text',()=>{
    const now=time+48*3600000
    const row=(chatId:string)=>({chatId,role:'char',time,data:chatId})
    const chat={message:[row('old'),{...row('boundary'),disabled:'allBefore'},
        {...row('u'),role:'user'},row('prior'),{...row('hidden'),disabled:true},
        {...row('flagged'),proactive:true}]}
    const ids=new Set(['old','prior','hidden','deleted'])
    const history=contactHistory(chat,ids,now,zone)
    expect(history.contacts.map((c:any)=>c.text)).toEqual(['prior','flagged'])
    expect(history.contacts.every((c:any)=>c.unanswered && c.speaker==='character' && c.localTime.includes('GMT-06:00'))).toBe(true)
    const packet=generationContext(chat,{intent:{topic:'an opinion'}},{automatic:true},now,zone,2,history)
    expect(packet.completedContacts).toEqual(history.contacts)
    expect(packet.circumstance).toContain('paraphrases')
    chat.message.push({...row('reply'),role:'user'})
    expect(contactHistory(chat,ids,now,zone).contacts).toEqual([])
    expect(contactHistory(chat,ids,time+60000,zone).contacts.every((c:any)=>!c.unanswered)).toBe(true)
})
test('stale scheduled prose cannot override an explicit user request, and a hold is not a request',()=>{
    const p={automatic:true,companion:true,description:'Companion contact is welcome.',anchorKind:'absolute-request',requestedAt:time}
    expect(occasion(p,time,zone).priority).toContain('asked')
    expect(occasion({...p,anchorKind:'temporary-hold'},time,zone).priority).toBeUndefined()
    const packet=generationContext({message:[]},{intent:{topic:'unrelated suggestion'}},p,time,zone,0)
    expect(JSON.stringify(packet)).not.toMatch(/unrelated suggestion|Companion contact is welcome/)
    expect(packet.requestedCheck).toContain('12:00:00')
})
test('expired personal plans do not become question cues about upcoming appointments',()=>{
    const chat={message:[{role:'char',time,data:"I'll play chess at 3 PM for 1 hour."}]}
    const packet=(hours:number)=>generationContext(chat,{intent:{topic:'Chess game at 3 PM today?'}},{automatic:true},time+hours*3600000,zone,0)
    expect(packet(4).intent).toBeUndefined()
    expect(packet(4).recentTurns[0].planSubject).toBe('character')
    expect(packet(1).intent.topic).toContain('3 PM')
    for (const topic of ['How was the 3 PM game?', 'Another game at 3 PM tomorrow?']) {
        expect(generationContext(chat,{intent:{topic}},{automatic:true},time+4*3600000,zone,0).intent.topic).toBe(topic)
    }
})
