import { describe, expect, test } from 'vitest'
import { Packr } from 'msgpackr'
import { gzipSync, deflateSync } from 'node:zlib'
import { mkdtemp, readFile, writeFile, stat, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { inspectBackup, compareManifests, fingerprintDatabase, readEntries, sha256 } from '../../scripts/migration/inspect.mjs'
import { encodeBackup, encodeBackupEntry } from './helpers/encode.js'
import { createSeedBackup } from './helpers/seed.js'
import { decodeRisuDat } from './helpers/normalize.js'
import { spawnServer } from './helpers/spawnServer.js'
import { createClient } from './helpers/client.js'

const packr = new Packr({ useRecords: false })
const magic = Buffer.from([0, 82, 73, 83, 85, 83, 65, 86, 69, 0, 7])
const backup = (db: unknown, extras: { name: string; data: Buffer }[] = []) => encodeBackup([
    { name: 'database.risudat', data: Buffer.concat([magic, packr.encode(db)]) }, ...extras,
])
function fixture(): any {
    const db: any = decodeRisuDat(readEntries(createSeedBackup()).get('database.risudat')!)
    db.requestLogEnabled = false
    db.maxContext = 16384
    db.formatingOrder = ['main', 'description', 'personaPrompt', 'chats', 'lastChat']
    db.presetRegex = [{ in: 'hello', out: 'hey', type: 'editoutput', flag: 'g' }]
    db.hypaV3 = true
    db.hypaV3Presets = [{ name: 'Original', settings: { memoryTokensRatio: 0.5 } }]
    const char = db.characters[0]
    char.exampleMessage = 'synthetic DM example'
    char.customscript = [{ in: 'clock', out: '{{time}}', type: 'editprocess' }]
    const chat = char.chats[0]
    chat.lastDate = 1700000000001
    chat.message.forEach((m: any, i: number) => Object.assign(m, { time: 1700000000000 + i, chatId: `message-${i}` }))
    chat.hypaV3Data = { summaries: [{ text: 'synthetic exam event', chatMemos: ['message-0'], isImportant: true, tags: ['event'], categoryId: 'events' }], categories: [{ id: 'events', name: 'Events' }] }
    chat.memoryPresetId = 'default'
    return db
}
const inspect = (db: unknown) => inspectBackup(backup(db))
const cli = path.resolve(import.meta.dirname, '../../scripts/audit-migration.mjs')
function block(type: number, name: string, value: unknown, compression = false) {
    const nameBytes = Buffer.from(name)
    const json = Buffer.from(JSON.stringify(value))
    const payload = compression ? gzipSync(json) : json
    const header = Buffer.alloc(3 + nameBytes.length + 4)
    header[0] = type
    header[1] = compression ? 1 : 0
    header[2] = nameBytes.length
    nameBytes.copy(header, 3)
    header.writeUInt32LE(payload.length, 3 + nameBytes.length)
    return Buffer.concat([header, payload])
}
function blockBackup(extra: Buffer[] = []) {
    const { characters, ...root } = fixture()
    return encodeBackup([{ name: 'database.risudat', data: Buffer.concat([
        Buffer.from('RISUSAVE\0'), block(0, 'config', { version: 1 }),
        block(1, 'root', root, true), block(2, 'char', characters[0]), ...extra,
    ]) }])
}

describe('read-only migration fidelity preflight', () => {
    test('retains every message/time/memory/config field without mutating the source', () => {
        const bytes = backup(fixture()), original = Buffer.from(bytes)
        const result = inspectBackup(bytes)
        expect(result.inspectionComplete).toBe(true)
        expect(result.counts).toMatchObject({ characters: 1, chats: 1, messages: 2, hypaSummaries: 1, messagesWithoutTimestamp: 0 })
        expect(result.database!.fields).toHaveProperty('/characters/0/chats/0/hypaV3Data/summaries/0/chatMemos/0')
        expect(result.database!.fields).toHaveProperty('/characters/0/chats/0/message/1/time')
        expect(bytes).toEqual(original)
        expect(JSON.stringify(result)).not.toContain('synthetic exam event')
        expect(compareManifests(result, inspectBackup(bytes)).equivalent).toBe(true)
    })

    test.each([
        ['middle message text', (d: any) => d.characters[0].chats[0].message[0].data = 'changed'],
        ['timestamp', (d: any) => d.characters[0].chats[0].message[0].time++],
        ['message order', (d: any) => d.characters[0].chats[0].message.reverse()],
        ['Hypa memo link', (d: any) => d.characters[0].chats[0].hypaV3Data.summaries[0].chatMemos[0] = 'missing'],
        ['Hypa importance', (d: any) => d.characters[0].chats[0].hypaV3Data.summaries[0].isImportant = false],
        ['regex', (d: any) => d.presetRegex[0].out = 'different'],
        ['prompt order', (d: any) => d.formatingOrder.reverse()],
        ['chat memory binding', (d: any) => d.characters[0].chats[0].memoryPresetId = 'off'],
        ['unknown future field', (d: any) => d.futureSetting = { nested: 'preserve me' }],
    ])('detects a change in %s without exclusion rules', (_, change) => {
        const before = fixture(), after = structuredClone(before)
        change(after)
        const diff = compareManifests(inspect(before), inspect(after))
        expect(diff.equivalent).toBe(false)
        expect(diff.changedFields.length).toBeGreaterThan(0)
    })

    test('distinguishes absent/null/undefined, array order, binary and large integers', () => {
        const a = fingerprintDatabase({ value: null, integer: 9007199254740993n })
        expect(a).not.toEqual(fingerprintDatabase({ integer: 9007199254740993n }))
        expect(a).not.toEqual(fingerprintDatabase({ value: undefined, integer: 9007199254740993n }))
        expect(a).not.toEqual(fingerprintDatabase({ value: null, integer: 9007199254740992n }))
        expect(fingerprintDatabase({ bin: Buffer.from([1, 2]) })).not.toEqual(fingerprintDatabase({ bin: Buffer.from([2, 1]) }))
    })

    test.each([8, 9])('reads legacy compressed variant %s with no normalization', (variant) => {
        const data = packr.encode(fixture()), header = Buffer.from(magic)
        header[10] = variant
        const bytes = encodeBackup([{ name: 'database.risudat', data: Buffer.concat([header, variant === 9 ? gzipSync(data) : deflateSync(data)]) }])
        expect(compareManifests(inspect(fixture()), inspectBackup(bytes)).equivalent).toBe(true)
    })

    test('flags encryption without attempting to decode encrypted bytes', () => {
        const result = inspectBackup(encodeBackup([
            { name: 'database.risudat', data: Buffer.from('not plaintext') },
            { name: 'encryption.risudat', data: Buffer.from('{}') },
        ]))
        expect(result.inspectionComplete).toBe(false)
        expect(result.database).toBeNull()
        expect(result.issues).toContainEqual({ code: 'ENCRYPTED_DATABASE' })
        expect(() => compareManifests(result, result)).toThrow('INCOMPARABLE_MANIFEST')
    })

    test('modern blocks have the same field fingerprints as a legacy database', () => {
        expect(compareManifests(inspect(fixture()), inspectBackup(blockBackup())).equivalent).toBe(true)
    })

    test.each([
        [12, 'kv:namespace', { important: 'must not disappear' }, 'UNSUPPORTED_SAVEKV_BLOCK'],
        [6, 'remote', { type: 2, name: 'remote-character' }, 'REMOTE_BLOCK_REQUIRES_RESOLUTION'],
        [255, 'future', {}, 'UNSUPPORTED_DATABASE_BLOCK'],
    ])('does not certify unsupported database block type %s', (type, name, value, code) => {
        const result = inspectBackup(blockBackup([block(type as number, name as string, value)]))
        expect(result.inspectionComplete).toBe(false)
        expect(result.issues).toContainEqual(expect.objectContaining({ code }))
        expect(compareManifests(result, result).equivalent).toBe(false)
    })

    test('rejects malformed modern block boundaries and gzip payloads', () => {
        const truncated = Buffer.concat([Buffer.from('RISUSAVE\0'), block(1, 'root', {})]).subarray(0, -1)
        expect(() => inspectBackup(encodeBackup([{ name: 'database.risudat', data: truncated }]))).toThrow('TRUNCATED_DATABASE_BLOCK')
        const badGzip = block(1, 'root', {})
        badGzip[1] = 1
        expect(() => inspectBackup(encodeBackup([{ name: 'database.risudat', data: Buffer.concat([Buffer.from('RISUSAVE\0'), badGzip]) }]))).toThrow('INVALID_OR_OVERSIZED_COMPRESSED_DATA')
    })

    test('flags missing attachment bytes, hashes all extras and detects changed bytes', () => {
        const db = fixture()
        db.characters[0].image = 'assets/image.png'
        db.characters[0].chats[0].message[0].data = '{{inlay::picture}}'
        const missing = inspect(db)
        expect(missing.references).toMatchObject({ missingAssets: 1, missingInlays: 1 })
        const extras = [{ name: 'image.png', data: Buffer.from('fake PNG') }, { name: 'inlay/picture.png', data: Buffer.from('fake image') }]
        const present = inspectBackup(backup(db, extras))
        expect(present.inspectionComplete).toBe(true)
        expect(present.references).toMatchObject({ missingAssets: 0, missingInlays: 0 })
        extras[0].data = Buffer.from('changed image')
        expect(compareManifests(present, inspectBackup(backup(db, extras))).changedEntries).toEqual(['image.png'])
    })

    test('refuses duplicate entries, truncated archives, missing DB and primitive DB roots', () => {
        expect(() => readEntries(Buffer.concat([encodeBackupEntry('a', Buffer.alloc(0)), encodeBackupEntry('a', Buffer.alloc(0))]))).toThrow('DUPLICATE_ENTRY')
        expect(() => inspectBackup(backup(fixture()).subarray(0, 30))).toThrow('TRUNCATED_BACKUP')
        expect(() => inspectBackup(encodeBackup([{ name: 'a', data: Buffer.alloc(0) }]))).toThrow('MISSING_DATABASE')
        expect(() => inspectBackup(backup(42))).toThrow('INVALID_DATABASE_ROOT')
    })

    test('flags plugin cold storage and accepts either cold backup filename convention', () => {
        const db = fixture()
        db.pluginCustomStorage = { _coldplugin: { 'ltm/value': 'cold-id' } }
        const missing = inspect(db)
        expect(missing.references).toMatchObject({ coldReferences: 1, missingColdItems: 1 })
        for (const name of ['coldstorage/cold-id.json', 'coldstorage_cold-id.json']) {
            const result = inspectBackup(backup(db, [{ name, data: Buffer.from('{}') }]))
            expect(result.references!.missingColdItems).toBe(0)
            expect(result.inspectionComplete).toBe(false) // hydration still requires review
            expect(result.issues).toContainEqual({ code: 'COLD_STORAGE_REQUIRES_HYDRATION' })
        }
    })

    test('CLI leaves input untouched, creates private output, and refuses overwrites', async () => {
        const dir = await mkdtemp(path.join(tmpdir(), 'migration-audit-'))
        try {
            const input = path.join(dir, 'copy.bin'), output = path.join(dir, 'manifest.json')
            const bytes = backup(fixture())
            await writeFile(input, bytes)
            const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' })
            const result = run('inspect', input, '--out', output)
            expect(result.status, result.stderr).toBe(0)
            expect(JSON.parse(result.stdout).source.unchangedAfterInspection).toBe(true)
            expect(result.stdout).not.toContain('synthetic exam event')
            expect((await stat(output)).mode & 0o777).toBe(0o600)
            expect(run('inspect', input, '--out', input).status).toBe(1)
            expect(run('inspect', input, '--out', output).status).toBe(1)
            const changed = fixture()
            changed.characters[0].chats[0].message[0].time++
            const changedInput = path.join(dir, 'changed.bin'), changedOutput = path.join(dir, 'changed.json')
            await writeFile(changedInput, backup(changed))
            expect(run('inspect', changedInput, '--out', changedOutput).status).toBe(0)
            expect(run('compare', output, output).status).toBe(0)
            expect(run('compare', output, changedOutput).status).toBe(2)
            expect(sha256(await readFile(input))).toBe(sha256(bytes))
            expect((await readdir(dir)).sort()).toEqual(['changed.bin', 'changed.json', 'copy.bin', 'manifest.json']) // no server logger/save side effects
        } finally { await rm(dir, { recursive: true, force: true }) }
    })
})

test('synthetic full-field fidelity through import, re-export and restore in a second process', async () => {
    const db = fixture()
    const first = await spawnServer({ env: { RISU_UPDATE_CHECK: 'false', RISU_TUNNEL_DISABLED: 'true', POCKETRISU_HOST: '127.0.0.1' } })
    let exported: Buffer
    try {
        const client = await createClient(first.port, first.password)
        expect((await client.importBackup(backup(db))).ok).toBe(true)
        exported = await client.exportBackup()
        const diff = compareManifests(inspect(db), inspectBackup(exported))
        expect(diff.changedFields).toEqual([])
        expect(diff.changedEntries).toEqual([])
        expect(diff.equivalent).toBe(true)
    } finally { await first.cleanup() }
    // Export restoration into another disposable process exercises the rollback
    // artifact boundary; the source application is never touched.
    const restored = await spawnServer({ env: { RISU_UPDATE_CHECK: 'false', RISU_TUNNEL_DISABLED: 'true', POCKETRISU_HOST: '127.0.0.1' } })
    try {
        const client = await createClient(restored.port, restored.password)
        expect((await client.importBackup(exported!)).ok).toBe(true)
        expect(compareManifests(inspectBackup(exported!), inspectBackup(await client.exportBackup())).equivalent).toBe(true)
    } finally { await restored.cleanup() }
})
