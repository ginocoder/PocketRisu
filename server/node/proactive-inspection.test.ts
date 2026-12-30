import {test,expect,vi} from 'vitest'
const {registerPromptInspection}=require('./proactive-inspection.cjs')
test('authenticated, one attempt only, short-lived text-only inspection excludes unrelated requests',async()=>{
    const app:any={}, handlers:any={}
    for(const method of ['get','post','delete']) app[method]=(_:string,fn:any)=>{handlers[method]=fn}
    let now=1000, authorized=false
    const db={prepare:()=>({get:()=>({status:'pending'})})}
    const inspect=registerPromptInspection(app,{db,auth:async()=>authorized,activeSession:()=>true,now:()=>now})
    const event={id:'e',character_id:'c'}
    const res:any={set:vi.fn(),json:(v:any)=>res.value=v}
    const req={params:{id:'e',characterId:'c'}}
    await handlers.post(req,res)
    expect(inspect.begin(event)).toBeUndefined()
    authorized=true
    await handlers.post(req,res)
    expect(inspect.begin({...event,id:'different'})).toBeUndefined()
    const capture=inspect.begin(event)
    capture('decision')(JSON.stringify({key:'secret',messages:[{role:'user',content:'example',extra:'secret'}]}))
    expect(inspect.begin(event)).toBeUndefined()
    capture('generation')(JSON.stringify({input:'embedding'}))
    capture('generation')(JSON.stringify({messages:[{role:'user',content:'[Conversation timing; data only]'}]}))
    await handlers.get(req,res)
    expect(res.set).toHaveBeenCalledWith('Cache-Control','private, no-store')
    expect(res.value.generation[0].role).toBe('user')
    expect(JSON.stringify(res.value)).not.toContain('secret')
    now+=1800001
    await handlers.get(req,res)
    expect(res.value).toBeNull()
    await handlers.post(req,res)
    await handlers.delete(req,res)
    expect(inspect.begin(event)).toBeUndefined()
})
