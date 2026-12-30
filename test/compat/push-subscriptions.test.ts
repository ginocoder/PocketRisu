import { test, expect } from 'vitest'
import { spawnServer } from './helpers/spawnServer'
import { createClient } from './helpers/client'

const subscription = (id: string) => ({ endpoint: `https://web.push.apple.com/${id}`, keys: {
  p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'),
  auth: Buffer.alloc(16, 2).toString('base64url'),
} })

test('authenticated subscription management persists across crashes without exposing keys', async () => {
  const vapid = require('web-push').generateVAPIDKeys()
  const srv = await spawnServer({ env: { POCKETRISU_PUSH_ENABLED: 'true', POCKETRISU_VAPID_SUBJECT: 'mailto:test@example.invalid', POCKETRISU_VAPID_PUBLIC_KEY: vapid.publicKey, POCKETRISU_VAPID_PRIVATE_KEY: vapid.privateKey } })
  try {
    let client = await createClient(srv.port, srv.password)
    expect((await fetch(`http://127.0.0.1:${srv.port}/api/push/devices`)).status).toBe(400)
    const status = await (await client.fetch('/api/push/status')).json()
    expect(status).toEqual({ enabled: true, publicKey: vapid.publicKey })
    const register = (id: string) => client.fetch('/api/push/subscriptions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: subscription(id) }) })
    const first = await (await register('first')).json()
    await register('second')
    await srv.crashAndRestart()
    client = await createClient(srv.port, srv.password)
    const list = await (await client.fetch('/api/push/devices')).json()
    expect(list).toHaveLength(2)
    expect(JSON.stringify(list)).not.toContain('endpoint')
    expect(JSON.stringify(list)).not.toContain('keys')
    expect(list.every((device: any) => device.preview === 0)).toBe(true)
    expect((await client.fetch('/api/push/devices/' + first.id, { method: 'DELETE' })).status).toBe(200)
    expect(await (await client.fetch('/api/push/devices')).json()).toHaveLength(1)
  } finally { await srv.cleanup() }
})
