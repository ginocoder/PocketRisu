import {test,expect,vi} from 'vitest'
import {installNotificationNavigation,notificationTarget} from './notificationNavigation'
test('notification targets require exact same-origin root URL and stable character/chat IDs',()=>{
    expect(notificationTarget('/?character=c&chat=t','https://risu.test')).toEqual({characterId:'c',chatId:'t'})
    for(const url of ['https://evil.test/?character=c&chat=t','/settings?character=c&chat=t','/?character=c','javascript:alert(1)']) expect(notificationTarget(url,'https://risu.test')).toBeNull()
})
test('warm app handles repeated clicks, queues while busy/loading and rejects foreign senders',async()=>{
    vi.useFakeTimers();const worker=new EventTarget();vi.stubGlobal('navigator',{serviceWorker:worker})
    let ready=false;const selected:any[]=[]
    const open=vi.fn((target:any)=>{if(!ready)return null;if(target.characterId==='gone')return false;selected.push(target);return true})
    const stop=installNotificationNavigation(open),ack=vi.fn()
    function message(url:string,origin=location.origin){const event=new Event('message');Object.assign(event,{data:{type:'POCKETRISU_OPEN_CHAT',url},source:{scriptURL:origin+'/sw.js'},ports:[{postMessage:ack}]});worker.dispatchEvent(event)}
    try {
        message('/?character=c&chat=one');expect(ack).toHaveBeenLastCalledWith({handled:true});expect(selected).toEqual([])
        ready=true;await vi.advanceTimersByTimeAsync(500);expect(selected).toEqual([{characterId:'c',chatId:'one'}])
        message('/?character=c&chat=two');message('/?character=d&chat=three')
        expect(selected.slice(-2)).toEqual([{characterId:'c',chatId:'two'},{characterId:'d',chatId:'three'}])
        message('/?character=gone&chat=t');expect(ack).toHaveBeenLastCalledWith({handled:false})
        message('/?character=evil&chat=t','https://evil.test');message('https://evil.test/?character=c&chat=t')
        expect(selected).toHaveLength(3)
    }finally{stop();vi.unstubAllGlobals();vi.useRealTimers()}
})
