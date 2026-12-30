import {test,expect} from 'vitest'
const {decisionPrompt}=require('./decision-prompt.cjs')
const {parseDecisionResponse}=require('./decision-response.cjs')
test('the send schema parses without priming a recent topic or fictional busy period',()=>{
    const prompt=decisionPrompt({companion:true,routines:true})
    const schema=JSON.parse(prompt.match(/\{"action":"send".*?\}\./)![0].slice(0,-1))
    schema.intent={category:'opinion',topic:'An unexpected design compromise'}
    schema.reason='A new angle'
    expect(parseDecisionResponse({choices:[{message:{content:JSON.stringify(schema)}}]},{requireIntent:true}).send).toBe(true)
    expect(prompt).toContain('at most 12 words and 100 characters')
    expect(prompt).toContain('routineCandidates')
    expect(prompt).not.toContain('grounded in recent conversation')
    expect(prompt).not.toContain('offscreen activities')
    expect(decisionPrompt({companion:false,previous:true})).toContain('paraphrases')
    expect(decisionPrompt({companion:true})).not.toContain('routineCandidates')
})
