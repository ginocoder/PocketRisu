const { createHash } = require('node:crypto');

function validateSubscription(input) {
    const endpoint = input?.endpoint;
    if (typeof endpoint !== 'string' || endpoint.length > 2048) throw Error('Invalid push subscription');
    const url = new URL(endpoint);
    const allowed = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'];
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
        !(allowed.includes(url.hostname) || url.hostname.endsWith('.push.apple.com'))) {
        throw Error('Unsupported push service');
    }
    const key = (name, length) => {
        const value = input?.keys?.[name];
        if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(value) ||
            Buffer.from(value, 'base64url').length !== length) throw Error('Invalid push keys');
        return value;
    };
    const keys = { p256dh: key('p256dh', 65), auth: key('auth', 16) };
    if (Buffer.from(keys.p256dh, 'base64url')[0] !== 4) throw Error('Invalid public key');
    return { endpoint, keys };
}

// Notification previews are plain text; chat rendering may visually hide the
// model's line indentation. Normalize only this derived delivery payload.
function notificationPreview(text) {
    return String(text || '').replace(/\r\n?/g, '\n')
        .split('\n').map(line => line.replace(/^[^\S\r\n]+/, '')).join('\n').trim().slice(0, 200);
}

function createPushService({ db, send, now = Date.now }) {
    db.exec(`CREATE TABLE IF NOT EXISTS push_devices (
        id TEXT PRIMARY KEY, subscription TEXT NOT NULL, preview INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS push_outbox (
        message_id TEXT NOT NULL, device_id TEXT NOT NULL, payload TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(message_id, device_id)
    )`);
    if (!db.prepare('PRAGMA table_info(push_outbox)').all().some(column => column.name === 'created_at')) {
        db.exec('ALTER TABLE push_outbox ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0');
    }
    const devices = () => db.prepare('SELECT id, preview, updated_at FROM push_devices').all();
    function remove(id) {
        db.transaction(() => {
            db.prepare('DELETE FROM push_devices WHERE id = ?').run(id);
            db.prepare('DELETE FROM push_outbox WHERE device_id = ?').run(id);
        })();
    }
    function subscribe(input, preview = false) {
        const subscription = validateSubscription(input);
        const id = createHash('sha256').update(subscription.endpoint).digest('hex');
        if (!devices().some(d => d.id === id) && devices().length >= 20) throw Error('Device limit reached');
        db.prepare('INSERT OR REPLACE INTO push_devices VALUES (?, ?, ?, ?)')
            .run(id, JSON.stringify(subscription), preview === true ? 1 : 0, now());
        return id;
    }
    // Caller must enqueue inside the SAME transaction as the durable message
    // commit. This service never generates a message or exposes a send API.
    function enqueue({ messageId, characterId, chatId, title, text }) {
        if (![messageId, characterId, chatId].every(v => typeof v === 'string' && v.length > 0 && v.length < 256)) {
            throw Error('Invalid notification identity');
        }
        for (const device of devices()) {
            const payload = {
                title: device.preview ? String(title || 'PocketRisu').slice(0, 80) : 'PocketRisu',
                body: device.preview ? notificationPreview(text) : 'New character message',
                tag: createHash('sha256').update(messageId).digest('hex'),
                url: '/?character=' + encodeURIComponent(characterId) + '&chat=' + encodeURIComponent(chatId),
            };
            db.prepare('INSERT OR IGNORE INTO push_outbox(message_id, device_id, payload, next_at, created_at) VALUES (?, ?, ?, ?, ?)')
                .run(messageId, device.id, JSON.stringify(payload), now(), now());
        }
    }
    let draining = false;
    async function drain() {
        if (draining) return;
        draining = true;
        try {
            // Do not burst stale Lock Screen messages after an extended outage.
            db.prepare("UPDATE push_outbox SET state = 'failed', payload = '{}' WHERE state IN ('pending', 'sending') AND created_at <= ?").run(now() - 3600_000);
            const due = db.prepare(`SELECT o.*, d.subscription FROM push_outbox o JOIN push_devices d ON d.id = o.device_id
                WHERE o.state IN ('pending', 'sending') AND o.next_at <= ? LIMIT 20`).all(now());
            for (const item of due) {
                db.prepare("UPDATE push_outbox SET state = 'sending', next_at = ? WHERE message_id = ? AND device_id = ?")
                    .run(now() + 60_000, item.message_id, item.device_id);
                try {
                    await send(JSON.parse(item.subscription), item.payload);
                    db.prepare("UPDATE push_outbox SET state = 'sent' WHERE message_id = ? AND device_id = ?")
                        .run(item.message_id, item.device_id);
                } catch (error) {
                    if ([404, 410].includes(error?.statusCode)) { remove(item.device_id); continue; }
                    const attempts = item.attempts + 1;
                    db.prepare('UPDATE push_outbox SET state = ?, attempts = ?, next_at = ? WHERE message_id = ? AND device_id = ?')
                        .run(attempts >= 5 ? 'failed' : 'pending', attempts, now() + Math.min(3_600_000, 30_000 * 2 ** attempts), item.message_id, item.device_id);
                }
            }
            // Dedup receipts have a bounded retention; no private text retained
            // after delivery. Message IDs must be globally unique at the caller.
            db.prepare("UPDATE push_outbox SET payload = '{}' WHERE state IN ('sent', 'failed')").run();
            db.prepare("DELETE FROM push_outbox WHERE state IN ('sent', 'failed') AND next_at < ?").run(now() - 30 * 86400_000);
        } finally { draining = false; }
    }
    return { subscribe, remove, devices, enqueue, drain };
}

function registerPush(app, { db, auth, env = process.env }) {
    const enabled = env.POCKETRISU_PUSH_ENABLED === 'true';
    const vapidDetails = { subject: env.POCKETRISU_VAPID_SUBJECT, publicKey: env.POCKETRISU_VAPID_PUBLIC_KEY, privateKey: env.POCKETRISU_VAPID_PRIVATE_KEY };
    const configured = enabled && Object.values(vapidDetails).every(Boolean);
    const service = createPushService({ db, send: async (subscription, payload) => {
        if (!configured) throw Error('Push disabled');
        return require('web-push').sendNotification(subscription, payload, { vapidDetails, TTL: 3600, timeout: 10_000 });
    } });
    app.get('/api/push/status', async (req, res) => {
        if (!await auth(req, res)) return;
        res.json({ enabled: Boolean(configured), publicKey: configured ? vapidDetails.publicKey : null });
    });
    app.get('/api/push/devices', async (req, res) => {
        if (!await auth(req, res)) return;
        res.json(service.devices());
    });
    app.post('/api/push/subscriptions', async (req, res) => {
        if (!await auth(req, res)) return;
        if (!configured) return res.status(503).json({ error: 'Push disabled' });
        try { res.json({ id: service.subscribe(req.body?.subscription, req.body?.preview) }); }
        catch { res.status(400).json({ error: 'Invalid or unsupported push subscription' }); }
    });
    app.delete('/api/push/devices/:id', async (req, res) => {
        if (!await auth(req, res)) return;
        service.remove(req.params.id);
        res.json({ success: true });
    });
    const timer = configured ? setInterval(() => { service.drain().catch(() => {}); }, 15_000) : null;
    timer?.unref();
    return { ...service, stop: () => timer && clearInterval(timer) };
}
module.exports = { validateSubscription, createPushService, registerPush };
