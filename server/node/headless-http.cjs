// Network is only reached by an explicitly enabled character worker. Provider
// URLs/keys come from its authenticated stored configuration, never a job body.
function createHeadlessHttp({ onPrompt, fetchImpl = fetch, allowTestLoopback = false, onFailure = () => {}, onRequestStart = () => {} } = {}) {
    function validate(url) {
        const parsed = new URL(url);
        const localTest = allowTestLoopback && parsed.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(parsed.hostname);
        if ((!localTest && parsed.protocol !== 'https:') || parsed.username || parsed.password) throw Error('HEADLESS_UNSUPPORTED:provider-url');
        return parsed.href;
    }
    async function fetchNative(url, arg = {}) {
        const target = validate(url);
        const options = {
            method: arg.method || 'POST', headers: arg.headers,
            body: arg.body, signal: AbortSignal.any([AbortSignal.timeout(Math.min(600_000, Math.max(1000, arg.requestTimeoutMs || 120_000))), ...(arg.signal ? [arg.signal] : [])]), redirect: 'error',
        };
        onRequestStart(); // Durable marker must succeed before dispatch.
        if (onPrompt) {
            try { onPrompt(options.body); } catch { /* Debugging cannot interrupt a request. */ }
        }
        try { return await fetchImpl(target, options); } catch (error) { onFailure(arg.signal?.aborted ? 'PROVIDER_ABORTED' : ['TimeoutError','AbortError'].includes(error?.name) ? 'PROVIDER_TIMEOUT' : 'PROVIDER_NETWORK_ERROR'); throw error; }
    }
    async function globalFetch(url, arg = {}) {
        const response = await fetchNative(url, { method: arg.method || 'POST', headers: { 'content-type': 'application/json', ...arg.headers }, body: JSON.stringify(arg.body), signal: arg.abortSignal, requestTimeoutMs: arg.requestTimeoutMs });
        if (!response.ok) onFailure('PROVIDER_HTTP_' + response.status);
        let data;
        try { data = await response.json(); } catch { if (response.ok) onFailure('PROVIDER_INVALID_RESPONSE'); data = { error: { message: 'Invalid provider response' } }; }
        return { ok: response.ok, status: response.status, data, headers: Object.fromEntries(response.headers) };
    }
    return { fetchNative, globalFetch };
}
module.exports = { createHeadlessHttp };
