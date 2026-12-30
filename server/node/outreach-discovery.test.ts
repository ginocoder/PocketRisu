import { test, expect } from 'vitest'
const { discoverOpportunity } = require('./outreach-discovery.cjs')
const chat = { id: 't', message: [{ role: 'user', chatId: 'u', data: 'exam tomorrow', time: 1 }] }
test('discovers restart-stable bounded opportunities without a manual reason', () => {
    const args = { characterId: 'c', chat, intervalMs: 7200000, now: 10000 }
    const event = discoverOpportunity(args)
    expect(event).toEqual(discoverOpportunity({ ...args, now: 20000 }))
    expect(event.payload).toMatchObject({ automatic: true, sourceMessageId: 'u' })
    expect(event.expiresAt - event.dueAt).toBe(7200000)
    expect(discoverOpportunity({ ...args, now: 7200001 }).id).not.toBe(event.id)
    expect(discoverOpportunity({ ...args, chat: { ...chat, message: [] } })).toBeNull()
    expect(discoverOpportunity({ ...args, chat: { ...chat, message: [{ ...chat.message[0], data: 'edited' }] } }).id).not.toBe(event.id)
})

test('distinguishes obsolete source messages from a missing conversation', () => {
    const { opportunitySourceProblem } = require('./outreach-discovery.cjs')
    const event = discoverOpportunity({ characterId:'c',chat,now:10000,intervalMs:7200000 })
    expect(opportunitySourceProblem(chat,event.payload)).toBeNull()
    expect(opportunitySourceProblem(null,event.payload)).toBe('missing-chat')
    expect(opportunitySourceProblem({...chat,message:[]},event.payload)).toBe('source-message-missing')
    expect(opportunitySourceProblem({...chat,message:[{...chat.message[0],data:'edited'}]},event.payload)).toBe('source-message-edited')
    expect(opportunitySourceProblem({...chat,message:[...chat.message,{role:'user',chatId:'new',data:'update',time:3}]},event.payload)).toBe('superseded-by-new-message')
})
