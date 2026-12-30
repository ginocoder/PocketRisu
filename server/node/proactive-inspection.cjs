// One explicitly selected check per server. Never log provider headers, URLs,
// responses or non-text parts. Captures are isolated from chat/backup storage.
function registerPromptInspection(app, {db,auth,activeSession,now}) {
    let slot, timer;
    function clear() {
        clearTimeout(timer);
        slot = undefined;
    }
    function expireAfter(ms) {
        clearTimeout(timer);
        slot.expiresAt = now()+ms;
        timer = setTimeout(clear,ms);
        timer.unref();
    }
    function match(characterId,id) {
        if (slot && now()>=slot.expiresAt) clear();
        return slot && slot.id===id && slot.characterId===characterId;
    }
    const path='/api/proactivity/:characterId/events/:id/prompts';
    for (const method of ['get','post','delete']) app[method](path,async(req,res)=>{
        if (!await auth(req,res)) return;
        if (method!=='get' && !activeSession(req,res,{changesData:false})) return;
        res.set('Cache-Control','private, no-store');
        const {characterId,id}=req.params;
        const event=db.prepare('SELECT status FROM proactive_events WHERE character_id=? AND id=?').get(characterId,id);
        if (!event) return res.status(404).json({code:'CHECK_MISSING'});
        if (method==='post') {
            if (event.status!=='pending') return res.status(409).json({code:'CHECK_NOT_PENDING'});
            clear();
            slot={characterId,id};
            expireAfter(24*3600000);
        }
        if (method==='delete' && match(characterId,id)) clear();
        res.json(match(characterId,id) ? slot : null);
    });
    function begin(event) {
        if (!match(event.character_id,event.id) || slot.decision) return;
        const target=slot;
        // The callback belongs to this single decision attempt. A later
        // generation after a defer must never appear beside this decision.
        return stage => body => {
            if (target!==slot || target[stage] || !match(event.character_id,event.id)) return;
            const {messages}=JSON.parse(body);
            if (!Array.isArray(messages)) return; // embedding request
            if (stage==='generation' && !messages.some(m=>typeof m.content==='string' && m.content.includes('[Conversation timing; data only]'))) return;
            target[stage]=messages.map(({role,name,content})=>({
                role, name, content:typeof content==='string' ? content : '[non-text content omitted]',
            }));
            expireAfter(30*60000);
        };
    }
    return {begin,clear};
}
module.exports={registerPromptInspection};
