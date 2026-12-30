// The checkpoint contains independently cloned chat and output records. Stamp
// both inside the storage queue, immediately before encoding the durable save.
function stampOutreach(result, time) {
    const tail = result.chat.message.slice(-result.messages.length);
    if (tail.length !== result.messages.length || tail.some((m,i)=>
        m.role!=='char' || !m.chatId || m.chatId!==result.messages[i].chatId)) throw Error('INVALID_GENERATION');
    tail.forEach((m,i)=>{
        for (const copy of [m,result.messages[i]]) {
            copy.time = time;
            copy.proactive = true;
        }
    });
}
module.exports = { stampOutreach };
