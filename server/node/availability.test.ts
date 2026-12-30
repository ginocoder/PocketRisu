import { test, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
const { validateAvailability, busyRules, availabilityRetryAt } = require('./availability.cjs')
const { createProactivity, policyGate, DEFAULT_POLICY } = require('./proactivity.cjs')
const week={id:'work',label:'Work',kind:'weekly',days:[1,2,3,4,5],start:'09:00',end:'17:00'}
test('validates bounded confirmed rules and rejects ambiguous or invalid settings',()=>{
    expect(validateAvailability([week])).toEqual([week])
    for(const rule of [{...week,days:[]},{...week,days:[7]},{...week,start:'25:00'},{...week,end:'09:00'},{...week,label:''},{id:'x',label:'Exam',kind:'dated',startAt:2,endAt:1}]) expect(()=>validateAvailability([rule])).toThrow('INVALID_AVAILABILITY')
    expect(()=>validateAvailability([week,week])).toThrow()
    expect(()=>validateAvailability(Array(33).fill(week))).toThrow()
})
test('weekly blocks are half-open, local-zone aware and overnight days belong to start day',()=>{
    const zone='America/Chicago'
    expect(busyRules([week],zone,Date.parse('2026-11-20T15:00:00Z'))).toHaveLength(1)
    expect(busyRules([week],zone,Date.parse('2026-11-20T23:00:00Z'))).toHaveLength(0)
    const night={...week,days:[5],start:'22:00',end:'02:00'}
    expect(busyRules([night],zone,Date.parse('2026-11-21T07:59:00Z'))).toHaveLength(1)
    expect(busyRules([night],zone,Date.parse('2026-11-22T07:00:00Z'))).toHaveLength(0)
})
test('overlapping dated/weekly rules wait until all blocks end; dated expiry creates no recurrence',()=>{
    const start=Date.parse('2026-11-20T16:00Z'),end=Date.parse('2026-11-20T23:30Z')
    const dated={id:'exam',label:'Exam',kind:'dated',startAt:start,endAt:end}
    expect(availabilityRetryAt([week,dated],'America/Chicago',start)).toBe(end)
    expect(busyRules([dated],'America/Chicago',end)).toHaveLength(0)
    expect(busyRules([dated],'America/Chicago',start+7*86400000)).toHaveLength(0)
})
test('DST repeated and missing hours produce actual next openings',()=>{
    const rule={...week,days:[0],start:'00:00',end:'03:00'}
    expect(availabilityRetryAt([rule],'America/Chicago',Date.parse('2026-03-08T07:30Z'))).toBe(Date.parse('2026-03-08T08:00Z'))
    expect(availabilityRetryAt([rule],'America/Chicago',Date.parse('2026-11-01T06:30Z'))).toBe(Date.parse('2026-11-01T09:00Z'))
})
test('busy policy suppresses all background inference, survives reopen and releases at the opening',async()=>{
    let time=Date.parse('2026-11-20T15:00Z');const db=new Database(':memory:')
    const decide=vi.fn(async()=>({send:false,reason:'Nothing needed',priority:'normal'}))
    const policy={...DEFAULT_POLICY,timezone:'America/Chicago',quietStart:0,quietEnd:0,availability:[week]}
    const create=()=>createProactivity({db,now:()=>time,policy,pipeline:{kind:'shared-character-pipeline'},decide,loadContext:async()=>({revision:'1',active:false,lastActivityAt:0}),commit:()=>{throw Error('No generation')}})
    try {
        const engine=create();engine.schedule({id:'e',characterId:'c',chatId:'t',dueAt:time,expiresAt:time+86400000});await engine.tick()
        expect(decide).not.toHaveBeenCalled();expect(db.prepare('SELECT reason_code,due_at FROM proactive_events').get()).toEqual({reason_code:'availability',due_at:Date.parse('2026-11-20T23:00Z')})
        time+=3600000;await create().tick();expect(decide).not.toHaveBeenCalled()
        time=Date.parse('2026-11-20T23:00Z');await create().tick();expect(decide).toHaveBeenCalledOnce()
        expect(db.prepare('SELECT status FROM proactive_events').get()).toEqual({status:'declined'})
    } finally {db.close()}
})
