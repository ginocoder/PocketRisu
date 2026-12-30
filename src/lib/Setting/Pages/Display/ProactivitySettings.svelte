<script lang="ts">
    import { onMount } from 'svelte';
    import { DBState } from 'src/ts/stores.svelte';
    import { forageStorage } from 'src/ts/globalApi.svelte';
    let available = $state(false);
    let characterId = $state('');
    let chatId = $state('');
    let enabled = $state(false);
    let automaticDiscovery = $state(false);
    let discoveryHours = $state(2);
    let outreachProfile = $state('follow-up'), minMinutes = $state(30), maxMinutes = $state(120), maxDeferrals = $state(3);
    let timezone = $state(Intl.DateTimeFormat().resolvedOptions().timeZone);
    let quietStart = $state(22), quietEnd = $state(8), cooldownHours = $state(6), inactivityMinutes = $state(30), dailyLimit = $state(2), unansweredLimit = $state(1), decisionLimit = $state(12);
    let description = $state(''), due = $state('');
    let status = $state('Loading background messaging settings…');
    let events = $state<any[]>([]), saved = $state<any[]>([]);
    let olderChecksOpen = $state(false), olderChecksLimit = $state(10);
    let busy = $state(false);
    let routineSuggestions = $state(false), suggestions = $state<any[]>([]), routineStatus = $state('');
    let availability = $state<any[]>([]), availabilityError = $state('');
    let ruleKind = $state('weekly'), ruleLabel = $state(''), ruleDays = $state<number[]>([1,2,3,4,5]);
    let ruleStart = $state('09:00'), ruleEnd = $state('17:00'), datedStart = $state(''), datedEnd = $state('');
    const weekdayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    function addAvailability() {
        if (!ruleLabel.trim() || availability.length >= 32) { availabilityError = 'Enter a label; maximum 32 busy periods.'; return; }
        const rule:any = { id:crypto.randomUUID(), label:ruleLabel.trim(), kind:ruleKind };
        if (ruleKind === 'weekly') {
            if (!ruleDays.length || !ruleStart || !ruleEnd || ruleStart === ruleEnd) { availabilityError='Choose days and different start/end times.'; return; }
            Object.assign(rule,{days:[...ruleDays],start:ruleStart,end:ruleEnd});
        } else {
            const startAt=new Date(datedStart).getTime(), endAt=new Date(datedEnd).getTime();
            if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt || endAt-startAt > 31*86400000) { availabilityError='Choose a valid period lasting no more than 31 days.'; return; }
            Object.assign(rule,{startAt,endAt});
        }
        availability=[...availability,rule]; ruleLabel=''; availabilityError='';
    }
    const current = $derived(DBState.db.characters.find(character => character.chaId === characterId));
    async function request(path: string, init: RequestInit = {}) {
        const storage = forageStorage.realStorage;
        if (!storage?.requestProactivity) throw Error('Background settings require server storage.');
        const response = await storage.requestProactivity(path, { ...init, headers: { 'content-type': 'application/json', ...init.headers } });
        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw Error(body.code || 'HTTP_' + response.status);
        }
        return response.json();
    }
    let inspection = $state<{id:string, note:string, text?:string} | null>(null)
    let inspectionVersion = 0
    async function inspect(id:string, method:'GET'|'POST'|'DELETE') {
        const version = ++inspectionVersion
        inspection = null
        try {
            const result = await request('/'+encodeURIComponent(characterId)+'/events/'+encodeURIComponent(id)+'/prompts', {method, cache:'no-store'})
            if (version !== inspectionVersion || method === 'DELETE') return
            const note = !result ? 'No capture available.' : !result.decision ? 'Waiting for the next decision.' :
                result.generation ? 'Decision and generation requests' : 'Decision only. Generation may be pending or skipped.'
            const text = ['decision','generation'].flatMap(stage =>
                (result?.[stage] || []).map((m:any,i:number) =>
                    [stage, i+1, m.role, m.name].filter(Boolean).join(' · ') + '\n' + m.content)
            ).join('\n\n')
            inspection = {id,note,text}
        } catch {
            if (version === inspectionVersion) inspection = {id,note:'Could not access this check. Refresh checks and try again.'}
        }
    }
    async function choose() {
        inspectionVersion++
        inspection = null
        olderChecksOpen = false; olderChecksLimit = 10;
        chatId = current?.chats[current.chatPage]?.id || current?.chats[0]?.id || '';
        const policy = saved.find(row => row.characterId === characterId);
        enabled = policy?.enabled ?? false;
        availability = JSON.parse(JSON.stringify(policy?.policy.availability ?? [])); availabilityError='';
        routineSuggestions = policy?.policy.routineSuggestions ?? false; suggestions=[]; routineStatus='';
        automaticDiscovery = policy?.policy.automaticDiscovery ?? false;
        outreachProfile = policy?.policy.outreachProfile ?? 'follow-up';
        minMinutes = (policy?.policy.recontactMinMs ?? 1800000) / 60000; maxMinutes = (policy?.policy.recontactMaxMs ?? 7200000) / 60000; maxDeferrals = policy?.policy.maxDeferrals ?? 3;
        discoveryHours = (policy?.policy.discoveryIntervalMs ?? 7200000) / 3600000;
        timezone = policy?.policy.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        quietStart = policy?.policy.quietStart ?? 22; quietEnd = policy?.policy.quietEnd ?? 8;
        cooldownHours = (policy?.policy.cooldownMs ?? 21600000) / 3600000;
        inactivityMinutes = (policy?.policy.inactivityMs ?? 1800000) / 60000;
        dailyLimit = policy?.policy.dailyLimit ?? 2; unansweredLimit = policy?.policy.unansweredLimit ?? 1; decisionLimit = policy?.policy.decisionLimit ?? 12;
        if (characterId) events = await request('/' + encodeURIComponent(characterId) + '/events');
        if (routineSuggestions) await refreshRoutines();
    }
    onMount(() => { (async () => {
        const config = await request(''); available = config.enabled; saved = config.characters;
        characterId = DBState.db.characters[0]?.chaId || '';
        await choose();
        status = available ? 'Choose a character and save its preferences.' : 'Background messaging is disabled on this server.';
    })().catch(() => { status = 'Background messaging settings are unavailable.'; }); });
    async function save() {
        busy = true;
        try {
            await request('/' + encodeURIComponent(characterId), { method: 'PUT', body: JSON.stringify({ enabled, policy: { routineSuggestions, availability, outreachProfile, recontactMinMs: minMinutes * 60000, recontactMaxMs: maxMinutes * 60000, maxDeferrals, automaticDiscovery, discoveryIntervalMs: discoveryHours * 3600000, timezone, quietStart, quietEnd, cooldownMs: cooldownHours * 3600000, inactivityMs: inactivityMinutes * 60000, dailyLimit, unansweredLimit, decisionLimit } }) });
            saved = (await request('')).characters; if (routineSuggestions) await refreshRoutines(); else suggestions=[]; status = 'Background messaging preferences saved.';
        } catch { status = 'Could not save preferences. Check timezone and limits.'; }
        finally { busy = false; }
    }
    async function refreshRoutines() {
        try { suggestions=await request('/'+encodeURIComponent(characterId)+'/routines'); routineStatus=suggestions.length ? '' : 'No reviewable routines found in recent checked conversation.'; }
        catch { routineStatus='Could not load routine suggestions.'; }
    }
    function useRoutine(suggestion:any) {
        if (availability.length >= 32) { routineStatus='Remove a busy period before adding another (maximum 32).'; return; }
        if (!availability.some(rule=>rule.id===suggestion.rule.id)) availability=[...availability,JSON.parse(JSON.stringify(suggestion.rule))];
        routineStatus='Added for review. Save preferences to confirm and apply this busy period.';
    }
    async function dismissRoutine(id:string) {
        try { await request('/'+encodeURIComponent(characterId)+'/routines/'+encodeURIComponent(id),{method:'DELETE'});suggestions=suggestions.filter(item=>item.id!==id); }
        catch { routineStatus='Could not dismiss suggestion.'; }
    }
    async function addEvent() {
        busy = true;
        try {
            const dueAt = new Date(due).getTime();
            if (!Number.isFinite(dueAt) || !description.trim()) throw Error('Invalid event');
            await request('/' + encodeURIComponent(characterId) + '/events', { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), chatId, dueAt, expiresAt: dueAt + 86400000, description: description.trim() }) });
            description = ''; events = await request('/' + encodeURIComponent(characterId) + '/events'); status = 'Context check scheduled.';
        } catch (error) { status = 'Could not schedule the check: ' + (error instanceof Error ? error.message : 'unknown error'); }
        finally { busy = false; }
    }
    async function cancel(id: string) {
        try { await request('/' + encodeURIComponent(characterId) + '/events/' + encodeURIComponent(id), { method: 'DELETE' }); events = await request('/' + encodeURIComponent(characterId) + '/events'); }
        catch { status = 'Could not cancel this check.'; }
    }
    function timestamp(value: number | null, seconds = false) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unknown (not recorded)';
        try { return new Intl.DateTimeFormat(undefined, { timeZone: timezone, month:'short', day:'numeric', hour:'numeric', minute:'2-digit', ...(seconds ? {second:'2-digit'} : {}) }).format(new Date(value)); } catch { return new Date(value).toISOString(); }
    }
    function checkTitle(event:any) { return payload(event.payload).companion ? 'Companion check' : payload(event.payload).description || 'Context check'; }
    function checkStatus(event:any) { return ({sent:'Sent',declined:'No message',pending:'Scheduled',deciding:'Deciding',generating:'Writing',prepared:'Saving',failed:'Failed',uncertain:'Needs review',expired:'Expired',cancelled:event.reasonCode==='superseded-interaction' ? 'Replaced' : 'Cancelled'} as Record<string,string>)[event.status] || event.status; }
    function checkNote(event:any) {
        if (event.reasonCode==='superseded-interaction') return 'Replaced after the conversation changed.';
        if (event.reasonCode==='quiet-hours') return 'Waiting until quiet hours end.';
        if (event.reasonCode==='cooldown') return 'Waiting for the message cooldown.';
        if (event.reasonCode==='availability') return 'Waiting until your busy period ends.';
        if (event.reasonCode==='user-active') return 'Waiting for a pause in activity.';
        if (event.reasonCode==='decision-budget') return 'Daily decision-call limit reached.';
        if (event.reasonCode==='daily-limit') return 'Daily message limit reached.';
        if (event.reasonCode==='unanswered') return 'Waiting for a reply to earlier outreach.';
        if (event.reasonCode==='pre-request-retry') return 'Local preparation failed; retry scheduled.';
        if (event.reasonCode==='pre-request-retries-exhausted') return 'Local preparation failed after two retries.';
        if (event.reasonCode==='decision-failed' && event.failureCode?.startsWith('INVALID_INTENT')) return 'The model returned an invalid topic or intent category. No chat message was saved.';
        if (event.reasonCode==='decision-failed') return 'Decision failed. No chat message was saved.';
        if (event.status==='uncertain') return 'Generation failed or was interrupted. Automatic replay is paused.';
        return '';
    }
    function payload(value: string) { try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; } }
</script>

<section class="p-4 space-y-3">
    <h3 class="font-semibold">Character-initiated messages</h3>
    <p class="text-sm">{status}</p>
    <label class="block">Character
        <select class="block border rounded p-2 w-full" bind:value={characterId} onchange={() => choose().catch(() => { status = 'Could not load this character.'; })}>
            {#each DBState.db.characters as character}<option value={character.chaId}>{character.name || 'Unnamed character'}</option>{/each}
        </select>
    </label>
    <label class="flex gap-2"><input type="checkbox" bind:checked={enabled} disabled={!available} /> Enable background context checks for this character</label>
    <p class="text-sm">Checks use your configured model API. The character can decide to send nothing.</p>
    <label class="flex gap-2"><input type="checkbox" bind:checked={automaticDiscovery} disabled={!available} /> Automatically look for reasons to reach out</label>
    <label class="block">Initiative profile <select bind:value={outreachProfile}><option value="follow-up">Conservative follow-up</option><option value="companion">Companion — ordinary contact is welcome</option></select></label>
    {#if outreachProfile === 'companion'}
        <p class="text-sm">Casual questions, opinions and interest-based topics do not need urgency. Recontact timing starts after the completed exchange. Quiet hours, cooldowns and budgets still win.</p>
        <label class="block">Earliest recontact (minutes) <input type="number" min="1" max="1440" bind:value={minMinutes} /></label>
        <label class="block">Preferred latest recontact (minutes) <input type="number" min="1" max="1440" bind:value={maxMinutes} /></label>
        <label class="block">Maximum model deferrals per plan <input type="number" min="0" max="6" bind:value={maxDeferrals} /></label>
        {#if cooldownHours * 60 > maxMinutes || inactivityMinutes > maxMinutes}<p role="status" class="text-sm">Your cooldown or inactivity limit exceeds the preferred window. It will delay contact; it is not bypassed.</p>{/if}
    {:else}
    <label class="block">Hours between automatic opportunities <input type="number" min="0.5" max="24" step="0.5" bind:value={discoveryHours} /></label>
    {/if}
    <p class="text-sm">Uses the selected conversation and existing memories. Each opportunity may use a decision-model call; no-send, quiet hours and all existing limits still apply. Disabled by default.</p>
    <details>
        <summary>Quiet hours and limits</summary>
        <div class="grid gap-2 mt-3">
            <label>Timezone <input class="border rounded p-1" bind:value={timezone} /></label>
            <label>Quiet hours start (0–23) <input class="border rounded p-1" type="number" min="0" max="23" bind:value={quietStart} /></label>
            <label>Quiet hours end (0–23; same value disables quiet hours) <input class="border rounded p-1" type="number" min="0" max="23" bind:value={quietEnd} /></label>
            <label>Hours between messages <input class="border rounded p-1" type="number" min="0.1" max="720" step="0.1" bind:value={cooldownHours} /></label>
            <label>Minimum inactive minutes <input class="border rounded p-1" type="number" min="1" max="43200" bind:value={inactivityMinutes} /></label>
            <label>Daily message limit <input class="border rounded p-1" type="number" min="0" max="10" bind:value={dailyLimit} /></label>
            <label>Maximum unanswered outreach <input class="border rounded p-1" type="number" min="0" max="3" bind:value={unansweredLimit} /></label>
            <label>Daily decision-call limit <input class="border rounded p-1" type="number" min="0" max="48" bind:value={decisionLimit} /></label>
        </div>
    </details>
    <details>
        <summary>Routine suggestions</summary>
        <label class="flex gap-2"><input type="checkbox" bind:checked={routineSuggestions} /> Suggest routines from explicit schedule statements</label>
        <p class="text-sm">Opt-in for Companion automatic checks. Suggestions share an existing decision call, with a slightly larger output budget; no extra scan call is made. Nothing blocks contact until you review it and save preferences. Silence and slow replies are not evidence of a routine. Suggestions cover weekly schedules only and expire after 30 days from the source statement.</p>
        <button disabled={!routineSuggestions || !characterId} onclick={refreshRoutines}>Refresh routine suggestions</button>
        <p class="text-sm">{routineStatus}</p>
        {#each suggestions as suggestion}
            <div class="border rounded p-2 text-sm">
                <p>{suggestion.rule.label}: {suggestion.rule.days.map((day:number)=>weekdayNames[day]).join(', ')} {suggestion.rule.start}–{suggestion.rule.end} · {timezone}</p>
                <p>Source statement (unconfirmed): {suggestion.quote}</p>
                <p>Expires: {timestamp(suggestion.expiresAt)}</p>
                <button onclick={() => useRoutine(suggestion)} disabled={availability.some(rule=>rule.id===suggestion.rule.id)}>Use as busy period</button>
                <button onclick={() => dismissRoutine(suggestion.id)}>Dismiss suggestion</button>
            </div>
        {/each}
    </details>
    <details>
        <summary>Class, work and other busy periods</summary>
        <p class="text-sm">Confirmed periods block background messages without a model call. Weekly rules use {timezone}; overnight periods belong to their start day. Ordinary replies are unaffected. Save preferences to apply additions or removals.</p>
        {#each availability as rule}
            <div class="border rounded p-2 text-sm"><p>{rule.label}: {rule.kind === 'weekly' ? rule.days.map((day:number)=>weekdayNames[day]).join(', ') + ' ' + rule.start + '–' + rule.end + ' · ' + timezone : timestamp(rule.startAt) + ' — ' + timestamp(rule.endAt)}</p>
            {#if rule.expiresAt}<p>Review/expiry: {timestamp(rule.expiresAt)}</p>{/if}
            <button onclick={() => { availability=availability.filter(item=>item.id !== rule.id) }}>Remove busy period</button></div>
        {/each}
        <label class="block">Busy period label <input maxlength="100" bind:value={ruleLabel} placeholder="Classes" /></label>
        <label class="block">Repeat <select bind:value={ruleKind}><option value="weekly">Weekly</option><option value="dated">One-time period</option></select></label>
        {#if ruleKind === 'weekly'}
            <div class="flex gap-2 flex-wrap">{#each weekdayNames as day,index}<label><input type="checkbox" value={index} bind:group={ruleDays} />{day}</label>{/each}</div>
            <label class="block">Busy from <input type="time" bind:value={ruleStart} /></label>
            <label class="block">Busy until <input type="time" bind:value={ruleEnd} /></label>
        {:else}
            <p class="text-sm">Enter these one-time dates in this device's local timezone: {Intl.DateTimeFormat().resolvedOptions().timeZone}. Saved times below display in {timezone}.</p>
            <label class="block">Busy starts <input type="datetime-local" bind:value={datedStart} /></label>
            <label class="block">Busy ends <input type="datetime-local" bind:value={datedEnd} /></label>
        {/if}
        <button onclick={addAvailability}>Add busy period</button>
        {#if availabilityError}<p role="alert">{availabilityError}</p>{/if}
    </details>
    <button class="border rounded px-3 py-2" disabled={!available || !characterId || busy} onclick={save}>Save preferences</button>
    <div class="space-y-2">
        <label class="block">Conversation <select class="block border rounded p-2 w-full" bind:value={chatId}>{#each current?.chats || [] as chat}<option value={chat.id}>{chat.name || 'Chat'}</option>{/each}</select></label>
        <label class="block">Reason to consider reaching out <input class="block border rounded p-2 w-full" maxlength="500" bind:value={description} placeholder="Follow up after the exam" /></label>
        <label class="block">Check after <input class="block border rounded p-2" type="datetime-local" bind:value={due} /></label>
        <p class="text-sm">Checks expire after 24 hours. Quiet hours, cooldowns and unanswered-message limits still apply.</p>
        <button class="border rounded px-3 py-2" disabled={!available || !chatId || busy} onclick={addEvent}>Schedule context check</button>
    </div>
    <button class="border rounded px-3 py-2" disabled={!characterId || busy} onclick={() => request('/' + encodeURIComponent(characterId) + '/events').then(value => { events=value }).catch(() => { status='Could not refresh checks.' })}>Refresh checks</button>
    <p class="text-sm">Check times: {timezone}</p>
    {#snippet contextCheck(event: any)}
        <div class="border rounded p-2 text-sm">
            <p class="font-semibold">{checkTitle(event)} · {checkStatus(event)}</p>
            {#if payload(event.decision).reason}<p>{payload(event.decision).reason}</p>{/if}
            {#if checkNote(event)}<p>{checkNote(event)}</p>{/if}
            <p>Created {timestamp(event.createdAt)} · {event.status === 'pending' ? 'Next check' : 'Scheduled'} {timestamp(event.status === 'pending' ? event.dueAt : event.scheduledAt)}</p>
            {#if event.decisionAt}<p>Decided {timestamp(event.decisionAt)}</p>
            {:else if event.resolvedAt}<p>Finished {timestamp(event.resolvedAt)}</p>{/if}
            {#if event.failureCode}<p>Error: {event.failureCode}</p>{/if}
            <details><summary class="cursor-pointer">Technical details</summary>
            <div class="space-y-1 mt-2">
            <p>Created: {timestamp(event.createdAt, true)}</p>
            <p>Originally scheduled: {timestamp(event.scheduledAt, true)}</p>
            <p>Next check / last due time: {timestamp(event.dueAt, true)}</p>
            <p>Latest decision started: {timestamp(event.decisionStartedAt, true)}</p>
            {#if event.attempts?.[0]?.outcomeAt}<p>Latest decision request finished: {timestamp(event.attempts[0].outcomeAt)}</p>{/if}
            <p>Latest decision made: {timestamp(event.decisionAt, true)}</p>
            {#if event.requestStarted !== undefined}<p>Current evaluation may have dispatched a provider request: {event.requestStarted === 1 ? 'Yes' : event.requestStarted === 0 ? 'No' : 'Unknown (legacy record)'} · Pre-request retries scheduled: {event.preRequestRetries ?? 0}/2</p>{/if}
            {#if event.reasonCode === 'pre-request-retry'}<p>Local preparation failed before any provider dispatch. A bounded retry is scheduled at the next check time.</p>{/if}
            {#if event.reasonCode === 'pre-request-retries-exhausted'}<p>Initial attempt and two pre-request retries failed. No provider request was dispatched by this evaluation.</p>{/if}
            <p>Resolved: {timestamp(event.resolvedAt, true)} · Model deferrals: {event.deferrals ?? 0}</p>
            {#if event.attempts?.length}<details><summary>Decision history</summary>{#each event.attempts as attempt}<p>Started: {timestamp(attempt.startedAt, true)} · Outcome: {timestamp(attempt.outcomeAt, true)} · {attempt.action || (event.status === 'failed' ? 'failed (legacy outcome not recorded)' : 'in progress / interrupted')} · {attempt.reasonCode || ''}</p>{/each}</details>{/if}
            {#if payload(event.payload).companion}<p>Preferred window: {timestamp(payload(event.payload).windowStart)} — {timestamp(payload(event.payload).windowEnd)} · Anchor: {timestamp(payload(event.payload).anchorAt)} ({payload(event.payload).anchorKind})</p>{/if}
            {#if event.status === 'expired'}<p>{payload(event.payload).companion ? 'This recontact plan ended without a message. A new completed conversation can create a new plan.' : 'The opportunity window ended without a message. A later automatic window can be evaluated.'}</p>{/if}
            {#if event.status === 'pending'}<p>Waiting for policy limits or the scheduled time; this is not a generation failure.</p>{/if}
            {#if event.reasonCode === 'superseded-interaction'}<p>This plan was replaced because the latest completed exchange changed (new messages or an edit). The replacement starts from that exchange. This cancellation alone does not mean a model request failed.</p>{#if payload(event.payload).replacement}<p>Change: {payload(event.payload).replacement.change} · Replacement check: {payload(event.payload).replacement.eventId}</p>{/if}{/if}
            {#if event.reasonCode === 'availability'}<p>A confirmed busy period is blocking outreach. No decision-model call is needed while this block applies.</p>{/if}
            {#if event.reasonCode === 'decision-failed'}<p>The decision attempt ended with an error; no valid send/no-send outcome was recorded. No character message or notification was produced by this check. No automatic inference retry is made.</p>{/if}
            {#if event.status === 'uncertain'}<p>Generation completion is uncertain. No automatic retry is made, to avoid duplicate messages or API charges. No new notification is queued without a committed message.</p>{/if}
            {#if event.failureCode}<p>{event.reasonCode === 'decision-failed' ? 'Decision diagnostic' : ['pre-request-retry','pre-request-retries-exhausted'].includes(event.reasonCode) ? 'Pre-request diagnostic' : 'Generation diagnostic (may identify the last failed upstream request)'}: {event.failureCode}</p>{/if}
            {#if payload(event.decision).normalizations?.length}<p>Locally normalized: {payload(event.decision).normalizations.join(', ')}</p>{/if}
            <details>
                <summary class="cursor-pointer">Inspect prompts</summary>
                <p>Private chat and memory text. Capture replaces any previous capture. Waits up to 24 hours for one decision, then keeps its requests in server memory for 30 minutes. No extra model call.</p>
                <div class="flex flex-wrap gap-2">
                    {#if event.status==='pending'}<button class="border rounded p-1" onclick={()=>inspect(event.id,'POST')}>Capture next attempt</button>{/if}
                    <button class="border rounded p-1" onclick={()=>inspect(event.id,'GET')}>View capture</button>
                    <button class="border rounded p-1" onclick={()=>inspect(event.id,'DELETE')}>Clear capture</button>
                </div>
                {#if inspection?.id===event.id && inspection}
                    <p>{inspection.note}</p>
                    {#if inspection.text}
                        <button class="underline" onclick={()=>{inspection=null}}>Hide prompts</button>
                        <pre class="whitespace-pre-wrap break-all max-h-96 overflow-auto select-text">{inspection.text}</pre>
                    {/if}
                {/if}
            </details>
            <p>Code: {event.reasonCode || '—'}</p>
            </div></details>
            {#if !['sent', 'declined', 'cancelled', 'expired', 'blocked', 'failed', 'uncertain', 'commit-failed'].includes(event.status)}<button class="border rounded px-2 py-1 mt-1" onclick={() => cancel(event.id)}>Cancel</button>{/if}
        </div>
    {/snippet}
    {#each events.slice(0, 3) as event}{@render contextCheck(event)}{/each}
    {#if events.length > 3}
        <details bind:open={olderChecksOpen}>
            <summary class="cursor-pointer">Show more checks ({events.length - 3} older)</summary>
            {#if olderChecksOpen}
                <div class="space-y-3 mt-3">
                    {#each events.slice(3, 3 + olderChecksLimit) as event}{@render contextCheck(event)}{/each}
                    {#if events.length > 3 + olderChecksLimit}
                        <button class="border rounded px-3 py-2" onclick={() => { olderChecksLimit += 10 }}>Show more checks (next {Math.min(10, events.length - 3 - olderChecksLimit)})</button>
                    {/if}
                </div>
            {/if}
        </details>
    {/if}
</section>
