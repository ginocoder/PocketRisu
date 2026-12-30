// Never persist raw exception messages, URLs, provider bodies or stack traces.
function failureCode(error) {
    const value = error?.code || error?.message;
    if (typeof value === 'string') {
        if (['DECISION_SHAPE_INVALID','DECISION_ACTION_INVALID','DECISION_SEND_FLAG_INVALID','DECISION_ACTION_CONFLICT','INTERRUPTED_BEFORE_REQUEST','SHARED_PIPELINE_UNAVAILABLE','DECISION_OUTPUT_TRUNCATED','DECISION_REFUSED','DECISION_EMPTY_RESPONSE','DECISION_RESPONSE_TOO_LARGE','DECISION_INVALID_JSON','DECISION_CONTEXT_TOO_LARGE','INVALID_DECISION','INVALID_DEFERRAL','INVALID_INTENT','INVALID_INTENT_MISSING','INVALID_INTENT_SHAPE','INVALID_INTENT_CATEGORY','INVALID_INTENT_TOPIC','INVALID_INTENT_TOPIC_TOO_LONG'].includes(value)) return value;
        if (/^PROVIDER_HTTP_[45]\d{2}$/.test(value)) return value;
        if (['PROVIDER_ABORTED','PROVIDER_NETWORK_ERROR','PROVIDER_TIMEOUT','PROVIDER_INVALID_RESPONSE','HEADLESS_TIMEZONE_MISMATCH','HEADLESS_GENERATION_FAILED','HEADLESS_NO_MESSAGE'].includes(value)) return value;
        if (value.startsWith('HEADLESS_UNSUPPORTED:')) {
            const feature = value.slice('HEADLESS_UNSUPPORTED:'.length);
            const known = ['feature','decision-model','unknown-character-reference','asset-manifest','group-chat','plugins','triggers-or-lua','preset-chain','emotion-or-image-generation','automatic-continuation','dynamic-assets','non-custom-dialogue-model','mcp-tools','viewport-cbs','contextual-embedding','local-summarization','image-generation','attachment-loader','vision-observation-unavailable','asset-loader','local-embedding','tokenizer','vision','provider-url','provider-feature','memory-model','dialogue-model','model-preset','json-schema','json-extraction','instruct-prompt','tools','token-ban','transport'];
            return known.includes(feature) ? 'HEADLESS_UNSUPPORTED:' + feature : 'HEADLESS_UNSUPPORTED';
        }
        if (/^VISION_[A-Z0-9_]+$/.test(value) || value === 'INVALID_IMAGE') return 'VISION_FAILED';
    }
    return 'GENERATION_ERROR_UNCLASSIFIED';
}
module.exports = {failureCode};
