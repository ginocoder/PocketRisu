const { createCharacterJobs } = require('./headless-jobs.cjs');
const { createHeadlessHttp } = require('./headless-http.cjs');
const { createHash } = require('node:crypto');

function registerHeadlessService(app, { db, auth, activeSession, store, kvGet, kvSet, getInlayAsset, vision, env = process.env }) {
    const enabled = env.POCKETRISU_HEADLESS_ENABLED === 'true';

    const createRuntime = async ({ job, snapshot, initiation, onPrompt, onRequestStart }) => {
        let lastFailure = null;
        const transport = createHeadlessHttp({ onPrompt, allowTestLoopback: env.NODE_ENV === 'test' && env.POCKETRISU_TEST_ALLOW_LOOPBACK_INFERENCE === 'true', onFailure: code => { lastFailure = code; }, onRequestStart });
        const { createHeadlessCharacter } = require('./headless-generated/character-runtime.cjs');
        const { loadDeepSeekTokenizer } = require('./headless-tokenizer.cjs');
        const tokenizer = await loadDeepSeekTokenizer();
        const embedding = {
            runEmbedding: async () => { throw Error('HEADLESS_UNSUPPORTED:local-embedding'); },
            globalFetch: transport.globalFetch,
            makeHashedStorageKey: async (prefix, raw) => prefix + createHash('sha256').update(raw).digest('hex') + '.json',
            readPersistentJson: async key => { const value = kvGet(key); return value ? JSON.parse(value.toString('utf8')) : null; },
            readPersistentJsonMany: async keys => new Map(keys.flatMap(key => { const value = kvGet(key); return value ? [[key, JSON.parse(value.toString('utf8'))]] : []; })),
            writePersistentJson: async (key, value) => kvSet(key, Buffer.from(JSON.stringify(value))),
        };
        const character = createHeadlessCharacter({ database: snapshot.database, characterId: job.character_id, chatId: job.chat_id,
            encode: async (text, modelId) => {
                const selected = snapshot.database.customModels?.find(model => model.id === (modelId || snapshot.database.aiModel));
                if (selected?.tokenizer !== 13) throw Error('HEADLESS_UNSUPPORTED:tokenizer');
                return tokenizer.encode(text);
            },
            transport, embedding, getInlayAsset,
            observeImage: async data => {
                if (!vision) throw Error('HEADLESS_UNSUPPORTED:vision');
                onRequestStart?.(); // Vision may call its separately configured provider.
                return (await vision.observe(data)).observation;
            },
            timezone: initiation?.timezone || env.POCKETRISU_TIMEZONE || undefined,
        });
        return { ...character, async generate(arg) {
            try { return await character.generate(arg); }
            catch (error) { if (lastFailure) throw Object.assign(new Error('HEADLESS_GENERATION_FAILED'), {upstreamFailureCode:lastFailure}); throw error; }
        } };
    };
    const generate = async args => (await createRuntime(args)).generate(args.initiation ? { initiation: args.initiation } : {});
    const validate = async args => { await createRuntime(args); };
    let jobs = null;
    if (enabled) {
        jobs = createCharacterJobs({ db, prepare: store.prepare, commit: store.commit, generate });
        jobs.recover();
    }
    app.get('/api/character-jobs/status', async (req, res) => {
        if (!await auth(req, res)) return;
        res.json({ enabled });
    });
    app.post('/api/character-jobs', async (req, res) => {
        if (!await auth(req, res)) return;
        if (!jobs) return res.status(503).json({ code: 'HEADLESS_DISABLED' });
        if (!activeSession(req, res, { changesData: false })) return;
        try {
            const job = jobs.submit({ id: req.body?.id, characterId: req.body?.characterId, chatId: req.body?.chatId });
            res.status(202).json(job);
        } catch { res.status(400).json({ code: 'INVALID_JOB' }); }
    });
    app.get('/api/character-jobs/:id', async (req, res) => {
        if (!await auth(req, res)) return;
        const job = jobs?.get(req.params.id);
        if (!job) return res.status(404).end();
        res.json(job);
    });
    app.delete('/api/character-jobs/:id', async (req, res) => {
        if (!await auth(req, res)) return;
        if (!activeSession(req, res, { changesData: false })) return;
        jobs?.cancel(req.params.id);
        res.json({ success: true });
    });
    const timer = jobs ? setInterval(() => { jobs.tick().catch(() => {}); }, 1000) : null;
    timer?.unref();
    return { jobs, validate, generate: args => { if (!enabled) throw Error('HEADLESS_DISABLED'); return generate(args); }, store, stop: () => timer && clearInterval(timer) };
}
module.exports = { registerHeadlessService };
