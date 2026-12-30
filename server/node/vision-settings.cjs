const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
function registerVisionSettings(app, { db, auth, activeSession = () => true, env = process.env, configFile, build }) {
    let persisted = configFile && fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : null;
    function assemble(settings) {
        const effective = { ...env, ...(settings || {}) };
        const handlers = new Map();
        const service = build({ get: (p, fn) => handlers.set('GET ' + p, fn), post: (p, fn) => handlers.set('POST ' + p, fn) }, { db, auth, env: effective });
        return { effective, handlers, service };
    }
    let current = assemble(persisted);
    let cacheVersion = randomUUID();
    app.get('/api/image-observations/cache-version', async (req, res) => {
        if (!await auth(req, res)) return;
        res.setHeader('Cache-Control', 'no-store');
        res.json({ version: cacheVersion });
    });
    for (const [method, route] of [['get', '/api/image-observations/status'], ['post', '/api/image-observations']]) {
        app[method](route, (req, res) => current.handlers.get(method.toUpperCase() + ' ' + route)(req, res));
    }
    app.get('/api/image-observations/config', async (req, res) => {
        if (!await auth(req, res)) return;
        const e = current.effective;
        res.json({ enabled: !!e.POCKETRISU_VISION_ENDPOINT && !!e.POCKETRISU_VISION_MODEL,
            endpoint: e.POCKETRISU_VISION_ENDPOINT || '', model: e.POCKETRISU_VISION_MODEL || '', hasKey: !!e.POCKETRISU_VISION_KEY,
            thinking: e.POCKETRISU_VISION_ENABLE_THINKING || 'default', maxTokens: Number(e.POCKETRISU_VISION_MAX_TOKENS || (e.POCKETRISU_VISION_ENABLE_THINKING === 'true' ? 4096 : 1024)), timeoutMs: Number(e.POCKETRISU_VISION_TIMEOUT_MS || 60000), persistent: !!configFile });
    });
    app.put('/api/image-observations/config', async (req, res) => {
        if (!await auth(req, res) || !activeSession(req, res, { changesData: false })) return;
        try {
            const b = req.body || {};
            if (typeof b.enabled !== 'boolean' || typeof b.endpoint !== 'string' || b.endpoint.length > 2048 || typeof b.model !== 'string' || b.model.length > 256 || !['default', 'true', 'false'].includes(b.thinking) || !Number.isInteger(b.maxTokens) || !Number.isInteger(b.timeoutMs)) throw Error('Invalid config');
            if (b.enabled && (!b.endpoint.trim() || !b.model.trim())) throw Error('Missing config');
            if (b.key !== undefined && (typeof b.key !== 'string' || b.key.length > 8192 || /[\r\n]/.test(b.key))) throw Error('Invalid key');
            const next = { POCKETRISU_VISION_ENDPOINT: b.enabled ? b.endpoint.trim() : '', POCKETRISU_VISION_MODEL: b.model.trim(),
                POCKETRISU_VISION_KEY: b.clearKey === true ? '' : b.key || current.effective.POCKETRISU_VISION_KEY || '',
                POCKETRISU_VISION_ENABLE_THINKING: b.thinking === 'default' ? '' : b.thinking,
                POCKETRISU_VISION_MAX_TOKENS: String(b.maxTokens), POCKETRISU_VISION_TIMEOUT_MS: String(b.timeoutMs) };
            const candidate = assemble(next); // Validate without an inference request.
            if (configFile) {
                fs.mkdirSync(path.dirname(configFile), { recursive: true, mode: 0o700 });
                const temp = configFile + '.tmp';
                const fd = fs.openSync(temp, 'w', 0o600);
                try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, JSON.stringify(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
                fs.renameSync(temp, configFile);
            }
            current = candidate; persisted = next; cacheVersion = randomUUID();
            res.json({ ok: true });
        } catch { res.status(400).json({ code: 'INVALID_VISION_CONFIG' }); }
    });
    return { revision: () => createHash('sha256').update(JSON.stringify(Object.keys(current.effective).filter(key => key.startsWith('POCKETRISU_VISION_')).sort().map(key => [key, current.effective[key]]))).digest('hex'), observe: data => { const service = current.service; if (!service) throw Error('VISION_DISABLED'); return service.observe(data); } };
}
module.exports = { registerVisionSettings };
