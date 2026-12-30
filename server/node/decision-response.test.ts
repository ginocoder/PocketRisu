import {test,expect} from 'vitest'
const {parseDecisionResponse}=require('./decision-response.cjs')
const valid={send:false,reason:'No need to interrupt.',priority:'normal'}
const response=(content:any,finish_reason='stop')=>({choices:[{finish_reason,message:{content}}]})
test('accepts plain or whole fenced JSON but never extracts answers from prose or reasoning',()=>{
    for(const text of [JSON.stringify(valid),'```json\n'+JSON.stringify(valid)+'\n```']) expect(parseDecisionResponse(response(text))).toMatchObject(valid)
    for(const text of ['Here is the answer: '+JSON.stringify(valid),'<think>reasoning</think>'+JSON.stringify(valid),'```json\n'+JSON.stringify(valid)+'\n```\n'+JSON.stringify(valid)]) expect(()=>parseDecisionResponse(response(text))).toThrow('DECISION_INVALID_JSON')
})
test('truncation, refusal, empty content, excessive output and schema failures are distinct',()=>{
    expect(()=>parseDecisionResponse(response(JSON.stringify(valid),'length'))).toThrow('DECISION_OUTPUT_TRUNCATED')
    expect(()=>parseDecisionResponse(response('', 'content_filter'))).toThrow('DECISION_REFUSED')
    expect(()=>parseDecisionResponse(response(null))).toThrow('DECISION_EMPTY_RESPONSE')
    expect(()=>parseDecisionResponse(response('a'.repeat(100001)))).toThrow('DECISION_RESPONSE_TOO_LARGE')
    expect(()=>parseDecisionResponse(response('{}'))).toThrow('DECISION_ACTION_INVALID')
})
test('irrelevant null or malformed intent cannot break valid defer/skip decisions',()=>{
    for(const intent of [null,{},'not used',{category:'other',topic:[]}]) {
        expect(parseDecisionResponse(response(JSON.stringify({...valid,intent})))).toEqual(valid)
        const deferred={action:'defer',reason:'A little later.',priority:'normal',nextCheckAt:'2026-11-21T20:00:00Z'}
        expect(parseDecisionResponse(response(JSON.stringify({...deferred,intent})))).toMatchObject({action:'defer',send:false,nextCheckAt:Date.parse(deferred.nextCheckAt)})
    }
})
test('send category normalization keeps the supplied topic and unknown/missing topics still fail',()=>{
    const send={action:'send',reason:'A natural check-in.',priority:'normal'}
    for(const category of ['Check_In',' check in ','checkin']) expect(parseDecisionResponse(response(JSON.stringify({...send,intent:{category,topic:'  How the day went  '}})))).toMatchObject({send:true,intent:{category:'check-in',topic:'How the day went'}})
    expect(()=>parseDecisionResponse(response(JSON.stringify(send)),{requireIntent:true})).toThrow('INVALID_INTENT_MISSING')
    for(const [intent,code] of [[null,'INVALID_INTENT_SHAPE'],[{category:'unknown',topic:'A real topic'},'INVALID_INTENT_CATEGORY'],[{category:'check-in',topic:''},'INVALID_INTENT_TOPIC'],[{category:'check-in',topic:'a'.repeat(301)},'INVALID_INTENT_TOPIC_TOO_LONG']]) expect(()=>parseDecisionResponse(response(JSON.stringify({...send,intent})))).toThrow(code)
})
test('optional metadata cannot invalidate an explicit decision; normalizations are local and auditable',()=>{
    const send={action:' SEND ',send:'true',intent:{category:'question',topic:'How the project went'}}
    const parsed=parseDecisionResponse(response(JSON.stringify(send)),{requireIntent:true})
    expect(parsed).toMatchObject({action:'send',send:true,priority:'normal',reason:'Reason omitted by model.',intent:send.intent})
    expect(parsed.normalizations).toEqual(expect.arrayContaining(['action-normalized','send-flag-normalized','reason-missing','priority-defaulted']))
    const long=parseDecisionResponse(response(JSON.stringify({...send,reason:'a'.repeat(700),priority:'urgent',reasonCode:'custom-label'})),{requireIntent:true})
    expect(long.reason).toHaveLength(500);expect(long.priority).toBe('normal');expect(long.reasonCode).toBeUndefined()
    expect(long.normalizations).toContain('reason-shortened')
    const {validateDecision}=require('./proactivity.cjs')
    expect(validateDecision(parsed)).toEqual(parsed)
})
test('never guesses missing/conflicting actions or treats the string false as send',()=>{
    const safe={reason:'Keep the pause.',priority:'NORMAL'}
    expect(parseDecisionResponse(response(JSON.stringify({...safe,send:' false '})))).toMatchObject({send:false,priority:'normal'})
    expect(parseDecisionResponse(response(JSON.stringify({...safe,action:'no_send',reasonCode:'EXPLICIT_NO_CONTACT'})))).toMatchObject({send:false,action:'skip',reasonCode:'explicit-no-contact'})
    expect(parseDecisionResponse(response(JSON.stringify({...safe,action:'skip',reasonCode:'a-new-label'})))).toMatchObject({send:false,reasonCode:'unclassified-skip'})
    for(const [value,code] of [[null,'DECISION_SHAPE_INVALID'],[[], 'DECISION_SHAPE_INVALID'],[{...safe},'DECISION_ACTION_INVALID'],[{...safe,send:'maybe'},'DECISION_SEND_FLAG_INVALID'],[{...safe,action:'send',send:false},'DECISION_ACTION_CONFLICT']]) expect(()=>parseDecisionResponse(response(JSON.stringify(value)))).toThrow(code)
})
