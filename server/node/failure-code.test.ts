import {test,expect} from 'vitest'
const {failureCode}=require('./failure-code.cjs')
const {createHeadlessHttp}=require('./headless-http.cjs')
test('failure diagnostics allow only fixed safe categories, never provider payloads or exception text',()=>{
    expect(failureCode(Error('PROVIDER_HTTP_429'))).toBe('PROVIDER_HTTP_429')
    expect(failureCode(Error('HEADLESS_UNSUPPORTED:token-ban'))).toBe('HEADLESS_UNSUPPORTED:token-ban')
    expect(failureCode(Error('HEADLESS_UNSUPPORTED:memory-model'))).toBe('HEADLESS_UNSUPPORTED:memory-model')
    expect(failureCode(Error('HEADLESS_UNSUPPORTED:private setting'))).toBe('HEADLESS_UNSUPPORTED')
    expect(failureCode(Error('VISION_PROVIDER_HTTP_404'))).toBe('VISION_FAILED')
    for(const error of [Error('secret private conversation'),{code:'PROVIDER_HTTP_429 secret key'},null]) expect(failureCode(error)).toBe('GENERATION_ERROR_UNCLASSIFIED')
})
test('HTTP adapter reports status without leaking response bodies, and separates network and timeout failures',async()=>{
    const codes:string[]=[]
    const http=createHeadlessHttp({onFailure:(code:string)=>codes.push(code),fetchImpl:async()=>new Response(JSON.stringify({error:{message:'private provider text'}}),{status:429})})
    expect((await http.globalFetch('https://example.invalid',{body:{}})).status).toBe(429)
    expect(codes).toEqual(['PROVIDER_HTTP_429'])
    for(const [name,expected] of [['TypeError','PROVIDER_NETWORK_ERROR'],['TimeoutError','PROVIDER_TIMEOUT']]) {
        const transport=createHeadlessHttp({onFailure:(code:string)=>codes.push(code),fetchImpl:async()=>{throw Object.assign(Error('sensitive'),{name})}})
        await expect(transport.globalFetch('https://example.invalid')).rejects.toThrow()
        expect(codes.at(-1)).toBe(expected)
    }
})
