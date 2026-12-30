import {test,expect} from 'vitest'
const {decisionPrompt}=require('./decision-prompt.cjs')
const {parseDecisionResponse}=require('./decision-response.cjs')
test('model-facing send/skip examples are valid JSON accepted by the same parser',()=>{
    const prompt=decisionPrompt({companion:true,routines:true})
    const send=prompt.split('Send example: ')[1].split('. Skip example: ')[0]
    const skip=prompt.split('Skip example: ')[1].split('. For defer')[0]
    const response=(content:string)=>({choices:[{message:{content}}]})
    expect(parseDecisionResponse(response(send),{requireIntent:true}).send).toBe(true)
    expect(parseDecisionResponse(response(skip),{requireIntent:true})).toMatchObject({send:false,reasonCode:'explicit-no-contact'})
    expect(prompt).toContain('at most 12 words and 100 characters')
    expect(prompt).not.toContain('days:[0=')
})
