import { test, expect, vi } from 'vitest'
import { mount, unmount } from 'svelte'
const mock=vi.hoisted(()=>({request:vi.fn()}))
vi.mock('src/ts/globalApi.svelte',()=>({forageStorage:{realStorage:{requestProactivity:(...args:any[])=>mock.request(...args)}}}))
vi.mock('src/ts/stores.svelte',()=>({DBState:{db:{characters:[{chaId:'c',name:'Rin',chatPage:0,chats:[{id:'t',name:'Chat'}]}]}}}))
import ProactivitySettings from './ProactivitySettings.svelte'
test('shows decision failure completion without claiming a valid model outcome or an ongoing legacy attempt',async()=>{
    mock.request.mockImplementation(async(path:string)=>new Response(JSON.stringify(path.endsWith('/events') ? [
        {id:'failed',status:'failed',reasonCode:'decision-failed',failureCode:'DECISION_INVALID_JSON',payload:'{}',decisionAt:null,attempts:[{startedAt:1000,outcomeAt:2000,action:'error',reasonCode:'DECISION_INVALID_JSON'}]},
        {id:'legacy',status:'failed',reasonCode:'decision-failed',payload:'{}',attempts:[{startedAt:1000,outcomeAt:null,action:null}]},
        {id:'retry',status:'pending',reasonCode:'pre-request-retry',payload:'{}',requestStarted:0,preRequestRetries:1}
    ] : {enabled:true,characters:[]})))
    const target=document.createElement('div');document.body.append(target);const app=mount(ProactivitySettings,{target})
    try {
        await vi.waitFor(()=>expect(target.textContent).toContain('Decision diagnostic: DECISION_INVALID_JSON'))
        expect(target.textContent).toContain('Latest decision request finished:')
        expect(target.textContent).toContain('Pre-request retries scheduled: 1/2')
        expect(target.textContent).toContain('Local preparation failed before any provider dispatch.')
        expect(target.textContent).toContain('failed (legacy outcome not recorded)')
        expect(target.textContent).not.toContain('in progress / interrupted')
    }finally{await unmount(app);target.remove();mock.request.mockReset()}
})
test('routine review stages a rule without saving until preferences are explicitly saved',async()=>{
    const candidate={id:'test',quote:'I work every Monday from 09:00 to 17:00.',expiresAt:Date.now()+86400000,rule:{id:'routine-test',label:'Work',kind:'weekly',days:[1],start:'09:00',end:'17:00',expiresAt:Date.now()+86400000}}
    let policy:any={routineSuggestions:true,outreachProfile:'companion',availability:[]}
    mock.request.mockImplementation(async(path:string,init:RequestInit={})=>{
        if(init.method==='PUT'){policy=JSON.parse(init.body as string).policy;return new Response(JSON.stringify({success:true}))}
        return new Response(JSON.stringify(path.endsWith('/events') ? [] : path.endsWith('/routines') ? (policy.availability.length ? [] : [candidate]) : {enabled:true,characters:[{characterId:'c',enabled:true,policy}]}))
    })
    const target=document.createElement('div');document.body.append(target);const app=mount(ProactivitySettings,{target})
    try {
        await vi.waitFor(()=>expect(target.textContent).toContain(candidate.quote))
        ;[...target.querySelectorAll('button')].find(button=>button.textContent==='Use as busy period')!.click()
        await vi.waitFor(()=>expect(target.textContent).toContain('Save preferences to confirm'))
        expect(mock.request.mock.calls.some(([,init])=>init?.method==='PUT')).toBe(false)
        ;[...target.querySelectorAll('button')].find(button=>button.textContent==='Save preferences')!.click()
        await vi.waitFor(()=>expect(policy.availability).toEqual([candidate.rule]))
    }finally{await unmount(app);target.remove();mock.request.mockReset()}
})
test('shows three recent checks, opens ten older checks at a time, and collapses the history',async()=>{
    const events=Array.from({length:27},(_,i)=>({id:String(i),status:'sent',payload:JSON.stringify({description:'Check number '+i}),decision:null}))
    mock.request.mockImplementation(async(path:string)=>new Response(JSON.stringify(path.endsWith('/events') ? events : {enabled:true,characters:[]})))
    const target=document.createElement('div');document.body.append(target);const app=mount(ProactivitySettings,{target})
    const rows=()=>[...target.querySelectorAll('p')].filter(p=>p.textContent?.startsWith('Check number '))
    try {
        await vi.waitFor(()=>expect(rows()).toHaveLength(3))
        expect(rows().map(p=>p.textContent)).toEqual(['Check number 0 · Sent','Check number 1 · Sent','Check number 2 · Sent'])
        const dropdown=[...target.querySelectorAll('details')].find(node=>node.querySelector('summary')?.textContent?.startsWith('Show more checks'))!
        dropdown.open=true;dropdown.dispatchEvent(new Event('toggle'))
        await vi.waitFor(()=>expect(rows()).toHaveLength(13))
        const more=()=>[...target.querySelectorAll('button')].find(button=>button.textContent?.startsWith('Show more checks'))
        more()!.click();await vi.waitFor(()=>expect(rows()).toHaveLength(23))
        more()!.click();await vi.waitFor(()=>expect(rows()).toHaveLength(27));expect(more()).toBeUndefined()
        dropdown.open=false;dropdown.dispatchEvent(new Event('toggle'))
        await vi.waitFor(()=>expect(rows()).toHaveLength(3))
    } finally {await unmount(app);target.remove();mock.request.mockReset()}
})
test('shows created/due/decision timestamps, unknown legacy times and preserves opt-in profile controls',async()=>{
    mock.request.mockImplementation(async(path:string,init:RequestInit={})=>new Response(JSON.stringify(init.method ? {success:true} : path.endsWith('/events') ? [{id:'new',chatId:'t',status:'pending',payload:'{}',decision:null,createdAt:Date.parse('2026-11-20T18:00:00Z'),scheduledAt:Date.parse('2026-11-20T19:00:00Z'),dueAt:Date.parse('2026-11-20T19:30:00Z'),decisionAt:Date.parse('2026-11-20T19:00:02Z')},{id:'legacy',status:'uncertain',failureCode:'PROVIDER_HTTP_429',payload:'{}',decision:null,createdAt:null,decisionAt:null}] : {enabled:true,characters:[{characterId:'c',enabled:true,policy:{availability:[{id:'appointment',label:'Appointment',kind:'dated',startAt:1795197600000,endAt:1795201200000}],outreachProfile:'companion',timezone:'UTC',recontactMinMs:1800000,recontactMaxMs:7200000}}]})))
    const target=document.createElement('div');document.body.append(target);const app=mount(ProactivitySettings,{target})
    try {
        await vi.waitFor(()=>expect(target.textContent).toContain('Originally scheduled:'))
        const technical=[...target.querySelectorAll('details')].find(node=>node.querySelector('summary')?.textContent==='Technical details')!;expect(technical.open).toBe(false);
        expect(target.textContent).not.toContain('2026');
        expect(target.textContent).toContain('Created:');expect(target.textContent).toContain('Latest decision made:')
        expect(target.textContent).toContain('PROVIDER_HTTP_429');expect(target.textContent).toContain('No automatic retry');
        expect(target.textContent).toContain('Unknown (not recorded)');expect(target.textContent).toContain('UTC')
        expect(target.textContent).toContain('Earliest recontact (minutes)')
        expect(target.textContent).toContain('Appointment:');
        [...target.querySelectorAll('button')].find(button=>button.textContent?.includes('Remove busy period'))!.click();
        const label=target.querySelector('input[placeholder="Classes"]') as HTMLInputElement; label.value='Classes'; label.dispatchEvent(new Event('input',{bubbles:true}));
        await new Promise(resolve=>setTimeout(resolve,0));
        [...target.querySelectorAll('button')].find(button=>button.textContent?.includes('Add busy period'))!.click();
        await vi.waitFor(()=>expect(target.textContent).toContain('Classes: Mon, Tue, Wed, Thu, Fri 09:00–17:00'));
        const save=[...target.querySelectorAll('button')].find(button=>button.textContent?.includes('Save preferences'))!
        save.click();await vi.waitFor(()=>expect(mock.request.mock.calls.some(([,arg])=>arg?.method==='PUT')).toBe(true))
        const body=JSON.parse(mock.request.mock.calls.find(([,arg])=>arg?.method==='PUT')![1].body)
        expect(body.policy.availability).toEqual([{id:expect.any(String),label:'Classes',kind:'weekly',days:[1,2,3,4,5],start:'09:00',end:'17:00'}]);
        expect(body.policy).toMatchObject({outreachProfile:'companion',recontactMinMs:1800000,recontactMaxMs:7200000})
    } finally {await unmount(app);target.remove();mock.request.mockReset()}
})

test('inspection is opt-in, renders prompt text inertly and clears it on request',async()=>{
    const path='/c/events/demo/prompts'
    mock.request.mockImplementation(async(p:string,init:RequestInit={})=>new Response(JSON.stringify(
        p===path ? init.method==='GET' ? {decision:[{role:'system',content:'<b>private example</b>'}]} : {id:'demo'} :
        p.endsWith('/events') ? [{id:'demo',status:'pending',payload:'{}'}] : {enabled:true,characters:[]})))
    const target=document.createElement('div');document.body.append(target)
    const app=mount(ProactivitySettings,{target})
    const button=(label:string)=>[...target.querySelectorAll('button')].find(b=>b.textContent===label)!
    try {
        await vi.waitFor(()=>expect(button('Capture next attempt')).toBeDefined())
        expect(mock.request.mock.calls.some(([p])=>p===path)).toBe(false)
        button('Capture next attempt').click()
        await vi.waitFor(()=>expect(target.textContent).toContain('Waiting for the next decision'))
        button('View capture').click()
        await vi.waitFor(()=>expect(target.textContent).toContain('<b>private example</b>'))
        expect(target.querySelector('pre b')).toBeNull()
        button('Clear capture').click()
        await vi.waitFor(()=>expect(target.textContent).not.toContain('private example'))
        expect(mock.request.mock.calls.filter(([p])=>p===path).map(([,init])=>init.method)).toEqual(['POST','GET','DELETE'])
    } finally {await unmount(app);target.remove();mock.request.mockReset()}
})
