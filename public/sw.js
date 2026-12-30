// @ts-nocheck

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url)
    const path = url.pathname.split('/')
    if(path[1] === 'sw'){
        try {
            switch (path[2]){
                case "check":{
                    let targetUrl = url
                    const headers = event.request.headers
                    const headerUrl = headers.get('x-register-url')
                    if(headerUrl){
                        targetUrl.pathname = decodeURIComponent(headerUrl)
                    }
                    event.respondWith(checkCache(targetUrl))
                    break
                }
                case "img": {
                    event.respondWith(getSource(url))
                    break
                }
                case "register": {
                    let targetUrl = url
                    const headers = event.request.headers
                    const headerUrl = headers.get('x-register-url')
                    if(headerUrl){
                        targetUrl.pathname = decodeURIComponent(headerUrl)
                    }
                    const noContentType = headers.get('x-no-content-type') === 'true'
                    event.respondWith(
                        registerCache(targetUrl, event.request.arrayBuffer(), noContentType)
                    )
                    break
                }
                case "init":{
                    event.respondWith(new Response("v2"))
                    break
                }
                case 'share':{
                    event.respondWith((async () => {
                        const formData = await event.request.formData();
                        /**
                         * @type {File}
                        */
                        const character = formData.get('character')
                        const preset = formData.get('preset')
                        const module = formData.get('module')
                        if(character){
                            const buf = await character.arrayBuffer()
                            await registerCache(`/sw/share/character`, buf, true)
                            return Response.redirect("/#share_character", 303)
                        }
                        if(preset){
                            const buf = await preset.arrayBuffer()
                            await registerCache(`/sw/share/preset`, buf, true)
                            return Response.redirect("/#share_preset", 303)
                        }
                        if(module){
                            const buf = await module.arrayBuffer()
                            await registerCache(`/sw/share/module`, buf, true)
                            return Response.redirect("/#share_module", 303)
                        }
                        return Response.redirect("/", 303)

                    })())
                    break
                }
                default: {
                    event.respondWith(new Response(
                        path[2]
                    ))
                }
            }
        } catch (error) {
            event.respondWith(new Response(`${error}`))
        }
    }
    if(path[1] === 'tf'){{
        event.respondWith(new Response("Cannot find resource from cache", {
            status: 404
        }))
    }}
})


async function checkCache(url){
    const cache = await caches.open('risuCache')

    if(url.pathname.startsWith("/sw/check")) {
        url.pathname = "/sw/img" + url.pathname.slice(9);
        return new Response(JSON.stringify({
            "able": !!(await cache.match(url))
        }))
    }

    return new Response(JSON.stringify({
        "able": !!(await cache.match(url))
    }))
}

async function getSource(url){
    const cache = await caches.open('risuCache')
    return await cache.match(url)
}

async function check(){

}

async function registerCache(urlr, buffer, noContentType = false){
    const cache = await caches.open('risuCache')
    const url = new URL(urlr)
    if(!noContentType){
        let path = url.pathname.split('/')
        path[2] = 'img'
        url.pathname = path.join('/')
    }
    const buf = new Uint8Array(await buffer)
    let headers = {
        "cache-control": "max-age=604800",
        "content-type": "image/png"
    }
    if(noContentType){
        delete headers["content-type"]
    }
    await cache.put(url, new Response(buf, {
        headers
    }))
    return new Response(JSON.stringify({
        "done": true
    }))
}
// Web Push only displays an already-persisted message. No silent inference.
self.addEventListener('push', event => {
    let data = {};
    try { data = event.data?.json() || {}; } catch {}
    const target = new URL(typeof data.url === 'string' ? data.url : '/', self.location.origin);
    const url = target.origin === self.location.origin ? target.pathname + target.search : '/';
    event.waitUntil(self.registration.showNotification(String(data.title || 'PocketRisu').slice(0, 80), {
        body: String(data.body || 'New character message').slice(0, 200),
        tag: typeof data.tag === 'string' ? data.tag.slice(0, 80) : 'pocketrisu-message',
        data: { url }, icon: '/logo_256.png',
    }));
});
// New workers can handle clicks without waiting for every old tab to close.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
function routeOpenClient(client, target) {
    return new Promise(resolve => {
        const channel = new MessageChannel();
        const finish = handled => { clearTimeout(timer); channel.port1.close(); resolve(handled); };
        const timer = setTimeout(() => finish(false), 2000);
        channel.port1.onmessage = event => finish(event.data?.handled === true);
        try { client.postMessage({ type:'POCKETRISU_OPEN_CHAT', url:target.pathname + target.search }, [channel.port2]); }
        catch { finish(false); }
    });
}
self.addEventListener('notificationclick', event => {
    event.notification.close();
    event.waitUntil((async () => {
        let target;
        try { target = new URL(event.notification.data?.url || '/', self.location.origin); } catch { return; }
        if (target.origin !== self.location.origin) return;
        const windows = (await self.clients.matchAll({ type:'window', includeUncontrolled:true }))
            .filter(client => new URL(client.url).origin === self.location.origin)
            .sort((a,b) => Number(!!b.focused) - Number(!!a.focused));
        for (const client of windows) {
            // Resume the existing app first. Reloading/navigating first can stall
            // in a suspended iOS window and would discard in-memory UI state.
            let focused=false;
            try { await client.focus(); focused=true; } catch {}
            if (await routeOpenClient(client,target)) { if(focused)return; break; }
            // Older pages have no message listener; retain cold-URL navigation.
            try { const navigated=await client.navigate(target.href); if(navigated){await navigated.focus();return;} } catch {}
        }
        await self.clients.openWindow(target.href);
    })());
});
