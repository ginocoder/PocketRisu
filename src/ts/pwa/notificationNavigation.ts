export type NotificationTarget = {characterId:string; chatId:string}
export function notificationTarget(value:unknown, origin:string):NotificationTarget | null {
    if (typeof value !== 'string' || value.length > 2048) return null
    try {
        const url=new URL(value,origin)
        if (url.origin!==origin || url.pathname!=='/') return null
        const characterId=url.searchParams.get('character'),chatId=url.searchParams.get('chat')
        return characterId && chatId && characterId.length<=256 && chatId.length<=256 ? {characterId,chatId} : null
    }catch{return null}
}

// null = not ready/busy; false = unavailable target; true = selected.
export function installNotificationNavigation(openTarget:(target:NotificationTarget)=>boolean|null) {
    if (!('serviceWorker' in navigator)) return ()=>{}
    let pending:NotificationTarget|null=null, timer:ReturnType<typeof setTimeout>|undefined
    function flush() {
        if (timer) clearTimeout(timer)
        timer=undefined
        if (!pending) return
        let result:boolean|null
        try {result=openTarget(pending)}catch{result=false}
        if (result===null) timer=setTimeout(flush,500)
        else pending=null
        return result
    }
    function message(event:MessageEvent) {
        if (event.data?.type!=='POCKETRISU_OPEN_CHAT') return
        // Only service-worker messages may select a chat, never cross-origin
        // postMessage senders or arbitrary navigation targets.
        const source=event.source as ServiceWorker|null
        try {if (!source?.scriptURL || new URL(source.scriptURL).origin!==location.origin) return}catch{return}
        const target=notificationTarget(event.data.url,location.origin)
        if (!target) return
        pending=target
        const result=flush()
        event.ports?.[0]?.postMessage({handled:result!==false})
    }
    navigator.serviceWorker.addEventListener('message',message)
    window.addEventListener('focus',flush)
    document.addEventListener('visibilitychange',flush)
    return ()=>{if(timer)clearTimeout(timer);navigator.serviceWorker.removeEventListener('message',message);window.removeEventListener('focus',flush);document.removeEventListener('visibilitychange',flush);pending=null}
}
