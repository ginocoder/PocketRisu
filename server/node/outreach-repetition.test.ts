import { test, expect } from 'vitest'
const { repeatedContact, olderExamples } = require('./outreach-repetition.cjs')
const { contactHistory, generationContext } = require('./outreach-context.cjs')
const { repeatsQuestion } = require('./companion-plans.cjs')

const delivery = 'did the puzzle box ever turn up?'
const beat = 'what if you had to solve a puzzle to the beat of a song? like every correct move is a note'
const archive = 'what if every time you fit a puzzle piece it played a note and when you finished you had a song'
const list = 'if you could delete one song from my karaoke list which one would it be'
test.each([
    [delivery, 'Did your puzzle box arrive yet?', true],
    [beat, 'what if you solved a puzzle to the beat of a song and each correct move played a note', true],
    [archive, 'each puzzle piece could play a note so the finished puzzle makes a song', false],
    [list, 'which song would you remove from my karaoke list?', false],
    [list, 'Which song would you remove from my karaoke setlist?', false],
    [list, 'I finally decided which song to cut from the karaoke list. Which one would you cut?', false],
    ['did you finish that book?', 'Have you finished your book yet', true],
    ['did you ever find the keys?', 'have you found your keys', true],
    ['How is your day going?', 'how was your day', true],
    ['¿Cómo va tu proyecto?', 'CÓMO va tu proyecto!!', true],
    ['the planetarium should sell constellation cookies', 'what if the planetarium sold constellation cookies?', false],
] as const)('blocks repeated contact %s → %s', (text,candidate,unanswered)=>{
    const history=[{text,unanswered}]
    expect(repeatedContact(candidate,history)).toBe(true)
    expect(repeatedContact('i just noticed the moon looks like a chipped dinner plate',history)).toBe(false)
})

test('keeps short greetings after replies, distinct questions, developments and changes of opinion',()=>{
    for (const [text,candidate] of [
        ['hey','hey'],['How is your day going?', 'how was your day'],
        [delivery,'Did you design the art on the puzzle box?'],
        [list, 'I added two duets to the karaoke list.'],
        [beat,'if you get it wrong the song goes all wobbly and you have to find the right note'],
        ['i like frozen pineapple pizza', 'i dont like frozen pineapple pizza'],
        ['the train leaves at 4 today','the train leaves at 6 today']
    ]) expect(repeatedContact(candidate,[{text,unanswered:false}]),candidate).toBe(false)
})
test('mentioning silence while developing an idea does not by itself mean asking again',()=>{
    const decision={reason:'Following up on a recent, unanswered idea with a new twist.',intent:{category:'follow-up',
        topic:'I was thinking about that puzzle-rhythm game idea. What if the puzzle got harder as the song sped up, and you had to finish before the last note?'}}
    const history=[{text:beat,unanswered:true}]
    expect(repeatsQuestion(decision,history)).toBe(false)
    expect(repeatedContact(decision.intent.topic,history)).toBe(false)
})
test('bounded history selects an old relevant contact beyond the dialogue window, respecting visibility and send receipts',()=>{
    const now=Date.parse('2026-12-22T21:00:00Z'), zone='America/Chicago'
    const char=(data:string)=>({data,role:'char',proactive:true,time:now-19*86400000})
    const message=[
        char('before boundary'),{...char('boundary'),disabled:'allBefore'},
        {...char('hidden'),disabled:true},{...char('comment'),isComment:true},
        {...char(list),chatId:'legacy',proactive:false},
        ...Array.from({length:12},(_,i)=>char('old outreach '+i)),
        ...Array.from({length:36},(_,i)=>({role:i%2?'char':'user',data:'ordinary '+i,time:now-3600000})),
        char(delivery)
    ]
    const history=contactHistory({message},new Set(['legacy','deleted']),now,zone)
    expect(history.recent).toHaveLength(32)
    expect(history.contacts).toMatchObject([{text:delivery,unanswered:true}])
    expect(history.comparison).toHaveLength(14)
    const intent={category:'interest',topic:'karaoke list'}
    const packet=generationContext({message},{intent},{automatic:true},now,zone,1,history)
    expect(packet.priorOutreachToAvoid).toHaveLength(6)
    expect(packet.priorOutreachToAvoid).toContainEqual({text:list,speaker:'character',unanswered:false,localTime:expect.stringContaining('2026-12-03')})
    expect(olderExamples(history.older,'unrelated').some((c:any)=>c.text===list)).toBe(false)
    expect(repeatedContact(list,history.comparison)).toBe(true)
    const many=Array.from({length:200},(_,i)=>char('contact number '+i))
    expect(contactHistory({message:many},new Set(),now,zone).comparison).toHaveLength(128)
})
