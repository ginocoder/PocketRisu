import {test,expect} from 'vitest'
import Database from 'better-sqlite3'
const {createRoutineSuggestions}=require('./routine-suggestions.cjs')
const {busyRules,validateAvailability}=require('./availability.cjs')
test('routine suggestions need exact user evidence, stay unconfirmed, deduplicate, and expire',()=>{
    const db=new Database(':memory:'), store=createRoutineSuggestions(db), now=Date.parse('2026-11-20T18:00Z')
    const quote='I work every Monday from 09:00 to 17:00.'
    const chat={id:'chat',message:[{chatId:'user',role:'user',data:quote,time:now},{chatId:'char',role:'char',data:quote,time:now}]}
    const candidate={sourceMessageId:'user',quote,label:'Work',days:[1],start:'09:00',end:'17:00'}
    try {
        store.capture('c',chat,[candidate,{...candidate,sourceMessageId:'char'},{...candidate,quote:'an invented statement'},{...candidate,start:'90:00'}],now,'America/Chicago')
        store.capture('c',chat,[candidate],now,'America/Chicago')
        expect(db.prepare('SELECT count(*) AS n FROM routine_suggestions').get()).toEqual({n:1})
        const list=store.list('c',chat,now,'America/Chicago');expect(list).toHaveLength(1)
        expect(store.list('c',chat,now,'UTC')).toHaveLength(0)
        expect(store.list('other',chat,now,'America/Chicago')).toHaveLength(0)
        expect(store.list('c',{...chat,message:[]},now,'America/Chicago')).toHaveLength(0)
        expect(busyRules([], 'America/Chicago',now)).toHaveLength(0)
        expect(store.list('c',chat,now+31*86400000,'America/Chicago')).toHaveLength(0)
        const confirmed=validateAvailability([list[0].rule]);store.syncConfirmed('c',confirmed)
        expect(store.list('c',chat,now,'America/Chicago')).toHaveLength(0)
        expect(busyRules(confirmed,'America/Chicago',Date.parse('2026-11-23T16:00Z'))).toHaveLength(1)
        expect(busyRules(confirmed,'America/Chicago',Date.parse('2026-12-28T16:00Z'))).toHaveLength(0)
        store.syncConfirmed('c',[]);expect(db.prepare('SELECT status FROM routine_suggestions').get()).toEqual({status:'dismissed'})
    } finally {db.close()}
})
test('dismissal survives re-opening the store and the same source is not proposed again',()=>{
    const db=new Database(':memory:'),now=Date.now(),chat={id:'t',message:[{chatId:'u',role:'user',data:'I work every Tuesday from 08:00 to 16:00.',time:now}]}
    const candidate={sourceMessageId:'u',quote:chat.message[0].data,label:'Work',days:[2],start:'08:00',end:'16:00'}
    try {
        const store=createRoutineSuggestions(db);store.capture('c',chat,[candidate],now,'UTC')
        const first=store.list('c',chat,now,'UTC')[0];store.dismiss('other',first.id);expect(store.list('c',chat,now,'UTC')).toHaveLength(1)
        store.dismiss('c',first.id);const copy=new Database(db.serialize())
        try {const reopened=createRoutineSuggestions(copy);reopened.capture('c',chat,[candidate],now,'UTC');expect(reopened.list('c',chat,now,'UTC')).toHaveLength(0)}finally{copy.close()}
    }finally{db.close()}
})
