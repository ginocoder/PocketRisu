import { describe, expect, it } from 'vitest'
import { selectContext, type Turn } from './contextAssembly'

const turn = (i: number, content = 'coffee', tokens = 12): Turn => ({
    chat: { role: i % 2 ? 'assistant' : 'user', content, memo: 't' + i }, time: 1e12 + i * 60000, tokens,
})
const many = (n: number) => Array.from({length:n}, (_, i) => turn(i))
function plan(turns: Turn[], texts: string[] = [], semantic = new Map<string,number>(), available = 9000) {
    return selectContext({ turns, totalRecords: texts.length, memoryLimit: 1536, available, count: async m => m.content.length,
        signals: { semantic, eligible: texts.map((text,i) => ({ text, chatMemos: ['s' + i], isImportant: false })) } })
}

describe('adaptive context selection', () => {
    it.each([3,72])('bridges the last exchange after %i hours without restoring the old session', async hours => {
        const turns = many(41)
        turns[40].time += hours * 3600000
        turns[40].chat.content = 'yes'
        expect((await plan(turns)).selection.start).toBe(37)
        for (const t of turns.slice(34,40)) t.time += hours * 3600000
        expect((await plan(turns)).selection).toMatchObject({start:34, boundary:'pause'})
    })
    it('keeps a contiguous suffix of whole turns, including a large latest user and continuation', async () => {
        const turns = [...many(20), turn(20,'long',3500),turn(21)]
        expect((await plan(turns, [], new Map(), 3524)).selection).toMatchObject({start:19,boundary:'budget'})
        expect((await plan(many(100))).selection.start).toBe(68)
        expect((await plan(many(100).map(t => ({...t,tokens:250})))).selection.start).toBe(92)
    })
    it('selects distinct high semantic evidence, never a flat ranking', async () => {
        const texts = ['departing aircraft', 'rain', 'trains']
        const turns = [turn(0, 'flight details')]
        expect((await plan(turns,texts,new Map(texts.map(t => [t,0.5])))).memory).toBeUndefined()
        const result = await plan(turns,texts,new Map(texts.map((t,i) => [t,i ? 0.5 : 0.8])))
        expect(result.selection.selected).toEqual([expect.objectContaining({index:0,reason:'semantic'})])
    })
    it('changes topics, skips oversized records, and suppresses overlapping summaries', async () => {
        const texts = ['coffee break', 'spruce '.repeat(2000), 'spruce house has green stained glass windows', 'spruce house has green stained glass windows today']
        const {selection,memory} = await plan([...many(8),turn(8,'spruce house status')],texts)
        expect(selection.omitted).toEqual({duplicate:1,unrelated:1,budget:1,inactive:0})
        expect(memory.content).not.toContain('coffee')
        expect(memory.content.match(/spruce/g)).toHaveLength(1)
    })
    it('retrieves a speaker-labelled archived line for explicit, specific references', async () => {
        const turns = many(61)
        turns[1].chat.content = 'opal box is under the stairs'
        turns[60].chat.content = 'remember the opal box?'
        expect((await plan(turns)).memory.content).toContain('Earlier assistant message: opal box is under the stairs')
        turns[60].chat.content = 'a new opal box'
        expect((await plan(turns)).memory).toBeUndefined()
    })
})

it('leaves space for a relevant event under pressure and protects the newest exchange', async () => {
    const result = await plan(many(11), ['coffee at noon'],new Map(),135)
    expect(result.memory.content).toContain('coffee at noon')
    expect(result.selection.start).toBeGreaterThan(0)
    expect(result.selection.start).toBeLessThanOrEqual(7)
    expect(result.selection.boundary).toBe('budget')
})
