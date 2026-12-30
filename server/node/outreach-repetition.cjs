// Local comparisons only. Preserve negations and numbers: a changed result,
// deadline or opinion can be a good reason to return to the same subject.
const filler = new Set(('a an the this that those these i im ive me my we our you your yours he she they their it its ' +
    'am is are was were be been being do did does have had has will would should could can if to of for at as and or ' +
    'in on with by from so just about every each what which why when where who how like really ever yet again still any ' +
    'ask asking whether check checking share sharing think thinking wonder wondering').split(' '));
const aliases = new Map([
    ['arrived','arrive'],['show up','arrive'],['showed up','arrive'],['turn up','arrive'],['turned up','arrive'],
    ['delete','remove'],['drop','remove'],['cut','remove'],['track','song'],['setlist','list'],
    ['finished','finish'],['done','finish'],['completed','finish'],['complete','finish'],
    ['bought','buy'],['got','get'],['found','find'],['sent','send'],['saw','see'],
]);

// Light inflection matching without an embedding model or another API call.
function term(token) {
    if (filler.has(token)) return '';
    const singular = token.length>4 ? token.replace(/([^s])s$/u, '$1') : token;
    if (filler.has(singular)) return '';
    const word = aliases.get(singular) || singular;
    return /^[a-z]{4,}(?:ed|ing|e)$/.test(word) ? word.replace(/(?:ed|ing|e)$/, '') : word;
}

function features(text) {
    const words = String(text || '').slice(0,4096).normalize('NFKC').toLowerCase()
        .replace(/['’]/g,'').match(/[\p{L}\p{M}\p{N}]+/gu) || [];
    const key = words.join(' ');
    const terms = new Set();
    for (let i=0; i<words.length; i++) {
        const pair = aliases.get(words[i]+' '+words[i+1]);
        const word = term(pair || words[i]);
        if (word) terms.add(word);
        if (pair) i++;
    }
    const question = /[?？]\s*$/u.test(text) || /^(?:if you|what|which|when|how|did|has|have|any|ask|check)\b/.test(key);
    const dailyCheck = /\bhow(?:s| is| was| has)? (?:your|the) day(?: been| going| so far| go)?$/.test(key);
    const numbers = words.filter(word=>/\p{N}/u.test(word)).join(' ');
    return { key, terms, question, dailyCheck, numbers };
}

function overlap(a,b) {
    let count=0;
    for (const word of a) if (b.has(word)) count++;
    return count;
}

// Always include the newest examples. Use the remaining space for contacts
// that a summary, the conversation or the proposed motive might bring back.
function olderExamples(older, focus) {
    if (!older.length) return undefined;
    const query = features(focus).terms;
    const matches = older.slice(3).map(item=>({item, score:overlap(features(item.text).terms,query)}))
        .sort((a,b)=>b.score-a.score).slice(0,3).map(row=>row.item);
    return [...older.slice(0,3),...matches];
}

function repeatedContact(candidate, history) {
    const next = features(candidate);
    if (!next.key) return false;
    return history.some(({text,unanswered})=>{
        const past = features(text);
        if (next.key===past.key && (unanswered || next.terms.size>=2 || next.key.length>=16)) return true;
        const a=next.terms, b=past.terms;
        if (unanswered && next.dailyCheck && past.dailyCheck) return true;
        if (next.numbers && past.numbers && next.numbers!==past.numbers) return false;
        const common=overlap(a,b);
        // An appended question can repeat an old ask even after a new preamble.
        if (next.question && past.question && common>=4 && common/b.size>=0.8) return true;
        if (['not','never','dont','didnt','no'].some(w=>a.has(w)!==b.has(w))) return false;
        // Require substantial evidence on both sides. A shared name, a single
        // interest or a short greeting from weeks ago is insufficient.
        const similarity = 2*common/(a.size+b.size || 1);
        if (common>=3 && similarity >= (common>=5 ? 0.65 : 0.72)) return true;
        if (common>=4 && common===Math.min(a.size,b.size) && common*2>=Math.max(a.size,b.size)) return true;
        return unanswered && common>=2 && common===a.size && common===b.size;
    });
}

module.exports = { olderExamples, repeatedContact };
