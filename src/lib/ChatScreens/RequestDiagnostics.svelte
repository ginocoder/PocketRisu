<script lang="ts">
    import { diagnosticDuration, diagnosticStages, requestDiagnostics } from '../../ts/process/requestDiagnostics'

    let { chatKey }: { chatKey: string } = $props()
    let trace = $derived($requestDiagnostics.get(chatKey))
    let tick = $state(performance.now())
    let latest = $derived(trace?.stages.at(-1))
    let end = $derived(trace?.endedTick ?? tick)
    const outcomes = { completed: 'Completed locally', failed: 'Failed', stopped: 'Stopped', preview: 'Preview ready' }
    const phases = { connecting: 'Awaiting response', thinking: 'Receiving reasoning', responding: 'Receiving answer',
        retrying: 'Retrying', stalled: 'No recent stream updates', background: 'Server job', done: 'Response finished', failed: 'Request failed', aborted: 'Request stopped' }
    let identity = $derived(trace?.generationId)
    let finished = $derived(trace?.outcome)
    $effect(() => {
        // Depend on identity/outcome, not stream chunks: keep one timer per view.
        if (!identity || finished) return
        tick = performance.now()
        const timer = setInterval(() => { tick = performance.now() }, 500)
        return () => clearInterval(timer)
    })
</script>

{#if trace && latest}
    <details class="request-diagnostics bg-bgcolor text-textcolor border border-darkborderc rounded-lg shadow-lg" aria-label="Request diagnostics">
        <summary class="cursor-pointer px-3 py-2 text-xs select-none">
            <span class="font-semibold">{trace.outcome ? 'Last request' : 'Request'}</span>
            · {trace.outcome ? outcomes[trace.outcome] : trace.stopRequested ? 'Stopping…' : diagnosticStages[latest.stage][0]}
            · {diagnosticDuration(trace.startedTick, end)}
        </summary>
        <div class="diagnostic-body border-t border-darkborderc px-3 py-2 text-xs space-y-3">
            <p>{diagnosticStages[latest.stage][1]}</p>
            {#if trace.stopRequested && !trace.outcome}<p>Stop requested. Waiting for the running pipeline to return.</p>{/if}
            <dl class="metrics">
                <dt>Started</dt><dd>{new Date(trace.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</dd>
                <dt>Total elapsed</dt><dd>{diagnosticDuration(trace.startedTick, end)}</dd>
                <dt>{trace.outcome ? 'Final stage' : 'Current stage'}</dt><dd>{diagnosticDuration(latest.tick, latest.endedTick ?? end)}</dd>
                {#if trace.imagesReused || trace.imagesRequested}
                    <dt>Image observations</dt><dd>{trace.imagesReused ?? 0} reused locally · {trace.imagesRequested ?? 0} server lookups (may be cached)</dd>
                {/if}
                {#if trace.imageCache}
                    <dt>Image cache session / turn</dt><dd>{trace.imageCache.session} / {trace.imageCache.turn} · {trace.imageCache.entries} entries</dd>
                    <dt>Image cache results</dt><dd>{Object.entries(trace.imageCacheReasons ?? {}).map(([reason, count]) => reason + ': ' + count).join(' · ')}</dd>
                {/if}
                {#if trace.attempts}
                    <dt>Request attempts</dt><dd>{trace.attempts} (includes retries / fallbacks)</dd>
                {/if}
                {#if trace.budget}
                    <dt>Input / context limit</dt><dd>{trace.budget.inputTokens.toLocaleString()} / {trace.budget.maxContext.toLocaleString()} tokens</dd>
                    <dt>Output budget</dt><dd>{trace.budget.outputTokens.toLocaleString()} tokens</dd>
                {/if}
                {#if trace.firstChunkTick !== undefined}
                    <dt>First stream update</dt><dd>{diagnosticDuration(trace.startedTick, trace.firstChunkTick)} after start</dd>
                    <dt>Stream updates</dt><dd>{trace.chunks.toLocaleString()} · {trace.characters.toLocaleString()} characters in latest output</dd>
                    <dt>{trace.outcome ? 'Last update to finish' : 'Since last update'}</dt><dd>{diagnosticDuration(trace.lastChunkTick!, end)}</dd>
                {/if}
                {#if trace.transport}
                    <dt>Adapter status</dt><dd>{phases[trace.transport.phase]}</dd>
                    <dt>Reported tokens</dt><dd>{trace.transport.responseTokens.toLocaleString()} answer · {trace.transport.thinkingTokens.toLocaleString()} reasoning</dd>
                    <dt>Reported rate</dt><dd>{trace.transport.tokPerSec.toFixed(1)} tokens/s</dd>
                    <dt>Reported retries</dt><dd>{trace.transport.retryAttempt}</dd>
                {/if}
            </dl>
            {#if trace.context}
                {@const ctx = trace.context}
                <details class="break-words">
                    <summary class="cursor-pointer">Context · {ctx.mode} · {ctx.input} estimated input tokens</summary>
                    <dl class="metrics">
                        {#each Object.entries(ctx.components) as [key, cost]}
                            <dt>{key}</dt><dd>{cost}</dd>
                        {/each}
                        <dt>Role formatting overhead</dt><dd>{ctx.input - Object.values(ctx.components).reduce((a,b) => a+b, 0)}</dd>
                        <dt>Free after output reserve</dt><dd>{ctx.remaining}</dd>
                        <dt>Active turns (enabled)</dt><dd>{ctx.range.join('–') || 'None'} · {ctx.boundary}</dd>
                        <dt>Memories in / out</dt><dd>{ctx.included} / {ctx.excluded}</dd>
                        {#if ctx.excerpt}<dt>Earlier turn</dt><dd>{ctx.excerpt}</dd>{/if}
                        {#each ctx.scores ?? [] as hit}
                            <dt>Eligible record {hit.index + 1}</dt><dd>{hit.reason} · {hit.score}</dd>
                        {/each}
                        {#each Object.entries(ctx.omitted ?? {}) as [key, n]}
                            {#if n}<dt>Excluded · {key}</dt><dd>{n}</dd>{/if}
                        {/each}
                    </dl>
                    <p>Estimated provider role order</p>
                    <p>{ctx.roles.join(' → ')}</p>
                </details>
            {/if}
            {#if trace.network.length}
                <div>
                    <p class="font-semibold mb-1">Recent OpenAI-compatible transport calls</p>
                    <ol class="space-y-1">
                        {#each trace.network as call}
                            <li class="flex justify-between gap-3">
                                <span>{call.failed ? 'Transport error' : call.endedTick === undefined ? 'Waiting for ' + call.boundary : (call.status ? 'HTTP ' + call.status + ' · ' : '') + call.boundary + ' received'}</span>
                                <span class="shrink-0 tabular-nums">{diagnosticDuration(call.tick, call.endedTick ?? end)}</span>
                            </li>
                        {/each}
                    </ol>
                </div>
            {/if}
            {#if !trace.outcome && end - latest.tick >= 30000}
                <p class="text-amber-400">This stage has taken over 30 seconds. The timer measures the wait; it does not identify a provider outage.</p>
            {/if}
            {#if trace.outcome === 'failed'}
                <p class="text-red-400">The pipeline ended without success. Check the existing error alert or request log for the error. A partial reply may remain.</p>
            {:else if trace.outcome === 'completed'}
                <p>Local reply processing finished. This is not a server-save acknowledgement.</p>
            {/if}
            <div>
                <p class="font-semibold mb-1">Stage history</p>
                {#if trace.omittedStages}<p>{trace.omittedStages} earlier transitions omitted.</p>{/if}
                <ol class="space-y-1">
                    {#each trace.stages as stage, index}
                        <li class="flex justify-between gap-3">
                            <span>{diagnosticStages[stage.stage][0]}{!trace.outcome && index === trace.stages.length - 1 ? ' · active' : ''}</span>
                            <span class="shrink-0 tabular-nums">{diagnosticDuration(stage.tick, stage.endedTick ?? end)}</span>
                        </li>
                    {/each}
                </ol>
            </div>
            <p class="opacity-70">This browser’s latest attempt only; cleared on reload. Stream updates are not token counts. Adapter metrics are available only on supported request paths and may be estimated. Transport timings include local networking/proxy work; internal routing retries and provider queue progress are unavailable. No prompts, reply text or keys are stored here.</p>
        </div>
    </details>
{/if}

<style>
    .request-diagnostics { position: absolute; top: .75rem; right: .75rem; z-index: 35; max-width: calc(100% - 1.5rem); }
    .request-diagnostics[open] { width: 24rem; }
    summary { overflow-wrap: anywhere; }
    .diagnostic-body { max-height: min(60dvh, 32rem); overflow-y: auto; overscroll-behavior: contain; }
    .metrics { display: grid; grid-template-columns: 1fr 1.3fr; gap: .35rem .75rem; }
    dt { opacity: .75; } dd { overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
</style>
