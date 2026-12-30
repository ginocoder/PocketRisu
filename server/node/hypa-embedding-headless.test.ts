import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createHypaEmbedding } from '../../src/ts/process/memory/hypaEmbeddingCore'
import { createHypaEmbeddingV2 } from '../../src/ts/process/memory/hypaEmbeddingV2Core'

function fixture() {
    const cache = new Map<string, any>(); const requests: any[] = []
    const db: any = { hypaModel: 'custom', hypaCustomSettings: { url: 'https://embedding.invalid/v1', model: 'Qwen/Qwen3-Embedding-8B', key: 'synthetic-key' } }
    const runtime: any = {
        getDatabase: () => db,
        globalFetch: async (url: string, arg: any) => {
            requests.push({ url, ...arg })
            const texts = Array.isArray(arg.body.input) ? arg.body.input : [arg.body.input]
            return { ok: true, status: 200, headers: {}, data: { data: texts.map((text: string) => ({ embedding: text.includes('exam') ? [1, 0] : [0, 1] })) } }
        },
        runEmbedding: async () => { throw Error('Local model disabled') },
        appendLastPath: (url: string, path: string) => url.replace(/\/$/, '') + '/' + path,
        isContextModel: () => false, getContextProvider: () => { throw Error('Contextual provider disabled') },
        makeHashedStorageKey: async (prefix: string, raw: string) => prefix + createHash('sha256').update(raw).digest('hex') + '.json',
        readPersistentJson: async (key: string) => cache.get(key) ?? null,
        readPersistentJsonMany: async (keys: string[]) => new Map(keys.filter(key => cache.has(key)).map(key => [key, cache.get(key)])),
        writePersistentJson: async (key: string, value: any) => { cache.set(key, value) },
    }
    const core = createHypaEmbedding(runtime)
    const v2 = createHypaEmbeddingV2({ ...runtime, getPersistedHypaVector: core.getPersistedHypaVector, setPersistedHypaVector: core.setPersistedHypaVector, localCapabilities: () => ({ gpu: false, cpuCores: 1, mobile: false }) })
    return { core, v2, requests, cache, runtime }
}

describe('original embedding behavior in Node with mocked Qwen transport', () => {
    it('uses the configured model, URL, key and existing cache for document and query vectors', async () => {
        const f = fixture(); const processor = new f.core.HypaProcesser('custom')
        await processor.addText(['exam tomorrow', 'a spruce house'])
        expect((await processor.similaritySearchScored('exam'))[0][0]).toBe('exam tomorrow')
        expect(f.requests.every(r => r.url === 'https://embedding.invalid/v1/embeddings')).toBe(true)
        expect(f.requests.every(r => r.body.model === 'Qwen/Qwen3-Embedding-8B')).toBe(true)
        expect(f.requests[0].headers.Authorization).toBe('Bearer synthetic-key')
        const previous = f.requests.length
        const next = new f.core.HypaProcesser('custom'); await next.addText(['exam tomorrow'])
        expect(f.requests.length).toBe(previous)
        expect(f.cache.size).toBeGreaterThan(0)
    })
    it('runs V2 similarity retrieval without navigator or browser storage', async () => {
        const f = fixture(); const processor = new f.v2.HypaProcessorV2<{ event: string }>({ model: 'custom' })
        await processor.addTexts([{ id: 'a', content: 'exam tomorrow', metadata: { event: 'exam' } }, { id: 'b', content: 'a spruce house', metadata: { event: 'house' } }])
        const result = await processor.similaritySearchScored('exam')
        expect(result[0][0].metadata).toEqual({ event: 'exam' })
        expect(f.requests.every(r => r.body.model === 'Qwen/Qwen3-Embedding-8B')).toBe(true)
    })
})
