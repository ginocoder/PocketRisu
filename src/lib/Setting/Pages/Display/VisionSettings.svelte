<script lang="ts">
    import { onMount } from 'svelte';
    import { forageStorage } from 'src/ts/globalApi.svelte';
    let enabled = $state(false), endpoint = $state(''), model = $state(''), key = $state(''), clearKey = $state(false), hasKey = $state(false);
    let thinking = $state('default'), maxTokens = $state(1024), timeoutMs = $state(60000);
    let status = $state('Loading image observer settings…'), busy = $state(false), ready = $state(false);
    async function request(init: RequestInit = {}) {
        const storage = forageStorage.realStorage;
        if (!storage?.requestVisionConfig) throw Error('Server storage required');
        const response = await storage.requestVisionConfig(init);
        if (!response.ok) throw Error('Settings request failed (' + response.status + ')');
        return response.json();
    }
    onMount(() => { void request().then(c => { enabled=c.enabled; endpoint=c.endpoint; model=c.model; thinking=c.thinking; maxTokens=c.maxTokens; timeoutMs=c.timeoutMs; hasKey=c.hasKey; ready=true; status=c.persistent ? 'Settings persist on this server.' : 'Persistence is unavailable in this runtime.' }).catch(() => { status='Image settings unavailable.' }) });
    async function save() {
        busy=true;
        try { await request({ method:'PUT', headers:{'content-type':'application/json'}, body:JSON.stringify({enabled,endpoint,model,key,clearKey,thinking,maxTokens,timeoutMs}) }); hasKey=clearKey ? false : !!key || hasKey; key=''; clearKey=false; status='Saved. New image requests use these settings; no restart needed.' }
        catch(e) { status=e instanceof Error ? e.message : 'Save failed' }
        finally { busy=false }
    }
</script>
<section class="p-4 space-y-3">
    <h3 class="font-semibold">Image reactions</h3>
    <p class="text-sm">{status}</p>
    <label class="flex gap-2"><input type="checkbox" bind:checked={enabled} /> Enable auxiliary image observer</label>
    <label class="block">Chat completions endpoint <input class="block border rounded p-2 w-full" bind:value={endpoint} placeholder="https://provider.example/v1/chat/completions" /></label>
    <label class="block">Vision model ID <input class="block border rounded p-2 w-full" bind:value={model} /></label>
    <label class="block">Replace API key <input type="password" autocomplete="new-password" class="block border rounded p-2 w-full" bind:value={key} placeholder={hasKey ? 'Key stored; leave blank to retain' : 'No key stored'} /></label>
    <label class="flex gap-2"><input type="checkbox" bind:checked={clearKey} /> Remove stored key</label>
    <label class="block">Thinking request <select bind:value={thinking}><option value="default">Provider default</option><option value="true">Request enabled</option><option value="false">Request disabled</option></select></label>
    <label class="block">Output token budget <input type="number" min="256" max="16384" bind:value={maxTokens} /></label>
    <label class="block">Timeout (milliseconds) <input type="number" min="1000" max="600000" bind:value={timeoutMs} /></label>
    <p class="text-sm">DeepSeek remains the dialogue model. Saving makes no provider call. Image processing may incur provider charges. Thinking support depends on the provider/model. The key stays on the server and is never returned here.</p>
    <button class="border rounded px-3 py-2" disabled={!ready || busy} onclick={save}>Save image settings</button>
</section>
