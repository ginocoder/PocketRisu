<script lang="ts">
    import { onMount } from 'svelte';
    import { applicationServerKey, pushRequest, registerAppWorker } from 'src/ts/pwa/push';
    let ready = $state(false);
    let preview = $state(false);
    let status = $state('Checking Web Push availability…');
    let devices = $state<{ id: string; preview: number; updated_at: number }[]>([]);
    let registration: ServiceWorkerRegistration;
    let key: Uint8Array<ArrayBuffer>;
    let busy = $state(false);
    onMount(() => {
        (async () => {
            if (!('PushManager' in window) || !('Notification' in window)) {
                status = 'Install this app on your iPhone Home Screen to use Web Push.'; return;
            }
            const config = await pushRequest('status');
            devices = await pushRequest('devices');
            if (!config.enabled) { status = 'Web Push is disabled on this server.'; return; }
            registration = await registerAppWorker();
            if (!registration) { status = 'Web Push requires a secure origin.'; return; }
            await navigator.serviceWorker.ready;
            key = applicationServerKey(config.publicKey);
            ready = true;
            status = Notification.permission === 'denied'
                ? 'Notifications are blocked in this device’s settings.' : 'Ready to enable notifications on this device.';
        })().catch(() => { status = 'Could not load Web Push settings.'; });
    });
    async function enable() {
        // subscribe is called directly from the click, before any await; the
        // browser permission prompt therefore retains the user gesture.
        const pending = registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        busy = true;
        try {
            const subscription = await pending;
            await pushRequest('subscriptions', { method: 'POST', body: JSON.stringify({ subscription: subscription.toJSON(), preview }) });
            devices = await pushRequest('devices');
            status = 'This device is subscribed. Save again to update its preview preference.';
        } catch { status = 'Could not enable notifications. Check device permission and server configuration.'; }
        finally { busy = false; }
    }
    async function remove(id: string) {
        busy = true;
        try {
            await pushRequest('devices/' + encodeURIComponent(id), { method: 'DELETE' });
            devices = await pushRequest('devices');
            status = 'Device subscription removed.';
        } catch { status = 'Could not remove this device.'; }
        finally { busy = false; }
    }
</script>

<section class="p-4 space-y-3">
    <h3 class="font-semibold">Closed-app Web Push</h3>
    <p class="text-sm">{status}</p>
    <label class="flex gap-2 items-center">
        <input type="checkbox" bind:checked={preview} />
        Show character name and message contents in notifications
    </label>
    <p class="text-sm">Previews are hidden by default. iPhone delivery requires Home Screen installation and HTTPS.</p>
    <button class="border rounded px-3 py-2" disabled={!ready || busy} onclick={enable}>Enable or save this device</button>
    {#each devices as device}
        <div class="flex gap-3 items-center text-sm">
            <span>Device {device.id.slice(0, 8)} · previews {device.preview ? 'on' : 'off'}</span>
            <button class="border rounded px-2 py-1" disabled={busy} onclick={() => remove(device.id)}>Remove</button>
        </div>
    {/each}
</section>
