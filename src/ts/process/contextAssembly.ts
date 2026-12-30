import type { OpenAIChat } from './characterPipelineCore'
import type { SerializableSummary } from './memory/hypav3Core'

export interface RecallSignals {
    // Request-local. Keys and source text never enter diagnostics.
    semantic: Map<string, number>
    eligible?: SerializableSummary[]
    originalCount?: number
}

export interface Turn {
    chat: OpenAIChat
    time?: number
    tokens: number
}

type Reason = 'important' | 'topic' | 'semantic' | 'continuity'
export interface Selection {
    start: number
    boundary: 'start' | 'pause' | 'window' | 'budget'
    selected: { index: number; score: number; reason: Reason }[]
    omitted: { inactive: number; unrelated: number; duplicate: number; budget: number }
    excerpt?: number
}

const HOUR = 3_600_000
const common = new Set('the and for this that what with from are was were have about how can you your they remember again did our when there then just earlier before please where which would could tell last does had his her who got'.split(' '))
function terms(text: string) {
    const normalized = text.normalize('NFKC').toLowerCase()
    const words = normalized.match(/[\p{L}\p{N}]+/gu) ?? []
    const keys = new Set<string>()
    for (const word of words) {
        if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) {
            const chars = Array.from(word)
            for (let i = 1; i < chars.length; i++) keys.add(chars[i-1] + chars[i])
        } else if ((word.length >= 3 || /\d/.test(word)) && !common.has(word)) keys.add(word)
    }
    return keys
}

function overlap(a: Set<string>, b: Set<string>) {
    let n = 0
    for (const key of a) if (b.has(key)) n++
    return n
}

function distinctSemanticHits(scores: Map<string, number>) {
    const values = [...scores.values()].filter(Number.isFinite).sort((a, b) => b - a)
    const median = values[Math.floor(values.length / 2)]
    // Ignore flat rankings. An embedding model's raw scale isn't a probability.
    return (key: string) => {
        const value = scores.get(key)
        return value > 0 && value > median && value >= median + (values[0] - median) * 0.8
    }
}

function rank(records: SerializableSummary[], query: Set<string>, signals: RecallSignals, bridge: boolean) {
    const frequency = new Map<string, number>()
    const documents = records.map(record => {
        const words = terms(record.text)
        const keys = new Set([...words, ...terms((record.tags ?? []).join(' '))])
        for (const key of query) if (keys.has(key)) frequency.set(key, (frequency.get(key) ?? 0) + 1)
        return { record, keys, words }
    })
    const semantic = distinctSemanticHits(signals.semantic)
    return documents.map(({ record, keys, words }, index) => {
        let relevance = 0
        for (const key of query) {
            if (keys.has(key)) relevance += Math.log(1 + records.length / frequency.get(key))
        }
        const related = semantic(record.text)
        const reason: Reason | undefined = relevance ? 'topic' : related ? 'semantic' :
            record.isImportant ? 'important' : bridge && index === records.length - 1 ? 'continuity' : undefined
        const score = relevance + (related ? 2 : 0) + (record.isImportant ? 1 : 0) + 1 / (records.length - index)
        return { record, index, words, reason, score }
    }).sort((a,b) => b.score - a.score || b.index - a.index)
}

function renderEvidence(texts: string[]) {
    // Encode delimiters so quoted text can't close the history section.
    return '<historical_observations>\n' + texts.map(text =>
        text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    ).join('\n\n') + '\n</historical_observations>'
}

export function requiredStart(turns: Turn[]) {
    const user = turns.findLastIndex(t => t.chat.role === 'user')
    return user < 0 ? Math.max(0, turns.length - 1) : user
}

export async function selectContext(options: {
    turns: Turn[]; available: number; memoryLimit: number; signals: RecallSignals
    totalRecords: number; topic?: string; count: (chat: OpenAIChat) => Promise<number>
}) {
    const { turns, available, signals, topic, count } = options
    const n = turns.length
    const records = signals.eligible ?? []
    const selection: Selection = { start: n, boundary: 'start', selected: [],
        omitted: { inactive: options.totalRecords - records.length, unrelated: 0, duplicate: 0, budget: 0 } }
    const anchor = requiredStart(turns)
    const current = turns[anchor]?.chat.content ?? ''
    const query = terms(topic || current)
    const vague = query.size <= 1 && !topic
    if (vague) {
        for (const turn of turns.slice(Math.max(0, anchor - 2), anchor))
            for (const key of terms(turn.chat.content)) query.add(key)
    }

    const ranked = rank(records, query, signals, vague && n <= 4)
    // In a tight window protect one matching record before extending an
    // already intelligible exchange. Never reserve space for unrelated filler.
    const first = ranked.find(item => item.reason && item.record.text.trim())
    const reserve = first ? await count({ role:'system', content:renderEvidence([first.record.text]) }) : 0
    const evidenceRoom = reserve <= Math.min(1536, options.memoryLimit) ? reserve : 0
    let spent = 0
    let crossedPause = false
    // Protect the user's outstanding turn, including any continuation after it.
    // A short exchange survives a pause. Longer exchanges get a bounded suffix.
    for (let i = n - 1; i >= 0; i--) {
        if (i < anchor) {
            const gap = (turns[i+1].time ?? NaN) - (turns[i].time ?? NaN)
            crossedPause ||= gap > 2 * HOUR
            if (n - i > 4 && crossedPause) { selection.boundary = 'pause'; break }
            if (n - i > 32 || (spent + turns[i].tokens > 2048 && n - i > 4)) {
                selection.boundary = 'window'; break
            }
            if (spent + turns[i].tokens + (n - i > 4 ? evidenceRoom : 0) > available) { selection.boundary = 'budget'; break }
        }
        selection.start = i
        spent += turns[i].tokens
    }

    const memoryBudget = Math.min(1536, options.memoryLimit, available - spent)
    const shown = new Set(turns.slice(selection.start).map(turn => turn.chat.memo).filter(Boolean))
    const accepted: { words: Set<string>; text: string; links: Set<string> }[] = []
    let used = 0
    for (const { record, index, words, reason, score } of ranked) {
        const text = record.text.trim()
        if (!reason || !text) { selection.omitted.unrelated++; continue }
        const links = new Set(record.chatMemos.filter(Boolean))
        if ((links.size && [...links].every(id => shown.has(id))) || accepted.some(other =>
            other.text === text || (words.size >= 5 && overlap(words, other.words) >= 0.85 * Math.max(words.size, other.words.size))
            || (links.size > 0 && overlap(links, other.links) === Math.max(links.size, other.links.size)))) {
            selection.omitted.duplicate++; continue
        }
        if (accepted.length >= 6 || used >= memoryBudget) { selection.omitted.budget++; continue }
        const cost = first?.index === index ? reserve : await count({ role: 'system', content: renderEvidence([record.text]) })
        if (used + cost > memoryBudget) { selection.omitted.budget++; continue }
        selection.selected.push({ index, reason, score: Math.round(score * 100) / 100 })
        accepted.push({ words, links, text })
        used += cost
    }
    selection.selected.sort((a,b) => a.index - b.index)
    const evidence = selection.selected.map(item => records[item.index].text)
    // For concrete references only, recover one complete source that summaries
    // missed. Search processed, enabled turns only. Never replay a stale image.
    if (selection.start && memoryBudget > used && !topic && query.size >= 2 &&
        /\b(remember|earlier|previously|yesterday|last|back then|you said|we discussed)\b/i.test(current)) {
        let best = 1
        for (let i = selection.start - 1; i >= 0; i--) {
            const { chat, tokens } = turns[i]
            if (tokens > memoryBudget - used || chat.multimodals?.length || accepted.some(a => a.links.has(chat.memo))) continue
            const words = terms(chat.content)
            if (accepted.some(a => a.text === chat.content.trim() ||
                (words.size >= 5 && overlap(words, a.words) >= 0.85 * Math.max(words.size, a.words.size)))) continue
            const hits = overlap(query, words)
            if (hits > best) { selection.excerpt = i; best = hits }
        }
        if (selection.excerpt !== undefined) {
            const { role, content } = turns[selection.excerpt].chat
            const quote = 'Earlier ' + role + ' message: ' + content
            if (await count({role:'system', content:renderEvidence([quote])}) + used <= memoryBudget) evidence.push(quote)
            else delete selection.excerpt
        }
    }
    const memory: OpenAIChat | undefined = evidence.length
        ? { role: 'system', memo: 'supaMemory', content: renderEvidence(evidence) } : undefined
    return { selection, memory }
}

export type Component = 'instructions' | 'identity' | 'examples' | 'persona' | 'lore' | 'memory' | 'history' | 'final'
export interface ContextInspection {
    mode: 'adaptive' | 'legacy'
    components: Partial<Record<Component, number>>
    input: number
    reserve: number
    remaining: number
    roles: string[]
    range: number[]
    included: number
    excluded: number
    boundary: Selection['boundary'] | 'legacy'
    omitted?: Selection['omitted']
    scores?: Selection['selected']
    excerpt?: number
}

export function sectionFor(key: string): Component {
    switch (key) {
        case 'description': return 'identity'
        case 'personaPrompt': case 'persona': return 'persona'
        case 'lorebook': return 'lore'
        case 'memory': return 'memory'
        case 'postEverything': return 'final'
        default: return 'instructions'
    }
}

// Independent of chat IDs, names and text. Only whitelisted roles leave here.
export function summarizeContext(args: {
    messages: OpenAIChat[]; costs: number[]; sections: WeakMap<OpenAIChat, Component>
    positions: Map<OpenAIChat, number>; provider: OpenAIChat[]
    input: number; reserve: number; limit: number; selection?: Selection
    total: number; included: number
}): ContextInspection {
    const { messages, costs, sections, positions, provider, input, reserve, limit, selection, total } = args
    const components: ContextInspection['components'] = {}
    const range: number[] = []
    let memory = false
    messages.forEach((chat, i) => {
        const key = sections.get(chat) ?? 'instructions'
        if (key === 'memory') memory = true
        components[key] = (components[key] ?? 0) + costs[i]
        if (positions.has(chat)) range.push(positions.get(chat) + 1)
    })
    const included = memory ? Math.min(total, args.included) : 0
    const omitted = selection && { ...selection.omitted, template: memory ? 0 : selection.selected.length }
    return {
        mode: selection ? 'adaptive' : 'legacy', components, input, reserve,
        remaining: limit - input - reserve,
        roles: provider.map(m => ['system','assistant','user','function'].includes(m.role) ? m.role : 'other'),
        range: range.length ? [Math.min(...range), Math.max(...range)] : [],
        included, excluded: total - included, boundary: selection?.boundary ?? 'legacy',
        omitted, scores: memory ? selection?.selected : undefined,
        excerpt: !memory || selection?.excerpt === undefined ? undefined : selection.excerpt + 1,
    }
}
