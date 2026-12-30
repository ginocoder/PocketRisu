const {validateDecision}=require('./proactivity.cjs');
function parseDecisionResponse(data, {requireIntent=false} = {}) {
    const choice=data?.choices?.[0];
    if (choice?.finish_reason === 'length') throw Error('DECISION_OUTPUT_TRUNCATED');
    if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal) throw Error('DECISION_REFUSED');
    let content=choice?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw Error('DECISION_EMPTY_RESPONSE');
    if (content.length > 100000) throw Error('DECISION_RESPONSE_TOO_LARGE');
    content=content.trim();
    // Accept only a single whole-response JSON fence, never extract a convenient
    // object from surrounding prose, reasoning, or multiple conflicting answers.
    const fence=/^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(content);
    if (fence) content=fence[1].trim();
    let decision;
    try { decision=JSON.parse(content); } catch { throw Error('DECISION_INVALID_JSON'); }
    const validated=validateDecision(decision);
    if (requireIntent && validated.send && !validated.intent) throw Error('INVALID_INTENT_MISSING');
    // Carry only validated decision fields and the separately validated optional
    // routine proposals. Do not merge an unused raw intent back into no-send.
    return {...validated,...(decision.routineCandidates !== undefined ? {routineCandidates:decision.routineCandidates} : {})};
}
module.exports={parseDecisionResponse};
