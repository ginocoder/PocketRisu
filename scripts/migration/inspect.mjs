// Read-only migration preflight. Do not import server utils: their logger opens
// SQLite databases on import, and their decoder normalizes IDs/skips blocks.
import { createHash } from 'node:crypto'
import { gunzipSync, unzipSync } from 'node:zlib'
import { Unpackr } from 'msgpackr'

export const SCHEMA_VERSION = 1
export const MAX_DECODED_BYTES = 256 * 1024 * 1024
const LEGACY = Buffer.from([0, 82, 73, 83, 85, 83, 65, 86, 69, 0])
const BLOCK_MAGIC = Buffer.from('RISUSAVE\0')
const unpackr = new Unpackr({ useRecords: false, int64AsType: 'bigint' })
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

export class InspectionError extends Error {
    constructor(code) { super(code); this.code = code }
}
const fail = (code) => { throw new InspectionError(code) }
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const escapePath = (key) => String(key).replaceAll('~', '~0').replaceAll('/', '~1')
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)

/** Same framing as test/compat/helpers/decode.ts, with strict unique names. */
export function readEntries(bytes) {
    const entries = new Map()
    let offset = 0
    const take = (length) => {
        if (offset + length > bytes.length) fail('TRUNCATED_BACKUP')
        const result = bytes.subarray(offset, offset + length)
        offset += length
        return result
    }
    while (offset < bytes.length) {
        const length = take(4).readUInt32LE()
        if (!length || length > 1024) fail('INVALID_ENTRY_NAME_LENGTH')
        const name = new TextDecoder('utf-8', { fatal: true }).decode(take(length))
        // Names are never filesystem paths to extract, even if otherwise valid.
        if (entries.has(name)) fail('DUPLICATE_ENTRY')
        entries.set(name, take(take(4).readUInt32LE()))
    }
    if (!entries.size) fail('EMPTY_BACKUP')
    return entries
}

function inflate(bytes, gzip = false) {
    try {
        return (gzip ? gunzipSync : unzipSync)(bytes, { maxOutputLength: MAX_DECODED_BYTES })
    } catch { fail('INVALID_OR_OVERSIZED_COMPRESSED_DATA') }
}

function decodeDatabase(bytes, issues) {
    let format = 'msgpack'
    let database
    try {
        if (bytes.subarray(0, BLOCK_MAGIC.length).equals(BLOCK_MAGIC)) {
            format = 'risusave-blocks'
            database = Object.create(null)
            const seen = new Set()
            let offset = BLOCK_MAGIC.length
            while (offset < bytes.length) {
                if (offset + 3 > bytes.length) fail('TRUNCATED_DATABASE_BLOCK')
                const type = bytes[offset++]
                const compression = bytes[offset++]
                const nameLength = bytes[offset++]
                if (compression > 1) fail('UNKNOWN_BLOCK_COMPRESSION')
                if (offset + nameLength + 4 > bytes.length) fail('TRUNCATED_DATABASE_BLOCK')
                const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, offset + nameLength))
                offset += nameLength
                const length = bytes.readUInt32LE(offset)
                offset += 4
                if (offset + length > bytes.length) fail('TRUNCATED_DATABASE_BLOCK')
                let payload = bytes.subarray(offset, offset + length)
                offset += length
                if (seen.has(name)) fail('DUPLICATE_DATABASE_BLOCK')
                seen.add(name)
                if (compression) payload = inflate(payload, true)
                if (type === 12) { issues.push({ code: 'UNSUPPORTED_SAVEKV_BLOCK' }); continue }
                if (type === 6) { issues.push({ code: 'REMOTE_BLOCK_REQUIRES_RESOLUTION' }); continue }
                if (![0, 1, 2, 4, 5, 7, 8, 9, 10, 11].includes(type)) {
                    issues.push({ code: 'UNSUPPORTED_DATABASE_BLOCK', type }); continue
                }
                if (type === 11 && payload.length === 0) continue
                const value = JSON.parse(payload.toString('utf8'))
                if (type === 0) {
                    if (!isRecord(value) || value.version !== 1) issues.push({ code: 'UNKNOWN_DATABASE_VERSION' })
                } else if (type === 1) {
                    if (!isRecord(value)) fail('INVALID_DATABASE_ROOT')
                    for (const [key, item] of Object.entries(value)) {
                        if (own(database, key)) fail('OVERLAPPING_DATABASE_FIELDS')
                        database[key] = item
                    }
                } else if (type === 2 || type === 7) {
                    if (!Array.isArray(database.characters)) database.characters = []
                    database.characters.push(value)
                } else if (type === 8) {
                    if (!isRecord(value) || typeof value.key !== 'string' || !own(value, 'data')) fail('INVALID_ROOT_COMPONENT')
                    if (own(database, value.key)) fail('OVERLAPPING_DATABASE_FIELDS')
                    database[value.key] = value.data
                } else {
                    const key = { 4: 'botPresets', 5: 'modules', 9: 'plugins', 10: 'loadouts', 11: 'pluginCustomStorage' }[type]
                    if (own(database, key)) fail('OVERLAPPING_DATABASE_FIELDS')
                    database[key] = value
                }
            }
        } else {
            let payload = bytes
            if (bytes.subarray(0, LEGACY.length).equals(LEGACY)) {
                const variant = bytes[LEGACY.length]
                format = { 7: 'legacy-raw', 8: 'legacy-compressed', 9: 'legacy-gzip' }[variant]
                if (!format) fail('UNKNOWN_DATABASE_FORMAT')
                payload = bytes.subarray(LEGACY.length + 1)
                if (variant !== 7) payload = inflate(payload, variant === 9)
            }
            database = unpackr.decode(payload)
        }
    } catch (error) {
        if (error instanceof InspectionError) throw error
        // Parser messages may include private content. Only expose a code.
        fail('UNREADABLE_DATABASE')
    }
    if (!isRecord(database)) fail('INVALID_DATABASE_ROOT')
    if (!Array.isArray(database.characters)) {
        issues.push({ code: 'MISSING_CHARACTER_LIST' })
    }
    return { database, format }
}

/** Hash every value/type/array length, preserving order, missing/null, and times.
 * Paths are JSON Pointers; manifests are sensitive even without raw values.
 */
export function fingerprintDatabase(database) {
    const fields = Object.create(null)
    function walk(value, path, depth = 0) {
        if (depth > 200) fail('DATABASE_TOO_DEEP')
        if (value === null) { fields[path] = sha256('null'); return }
        if (ArrayBuffer.isView(value)) {
            fields[path] = sha256(Buffer.concat([Buffer.from('binary:'), Buffer.from(value.buffer, value.byteOffset, value.byteLength)]))
        } else if (value instanceof Date) {
            fields[path] = sha256('date:' + value.getTime())
        } else if (Array.isArray(value)) {
            fields[path] = sha256('array:' + value.length)
            value.forEach((item, index) => walk(item, `${path}/${index}`, depth + 1))
        } else if (isRecord(value)) {
            if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail('UNSUPPORTED_DATABASE_VALUE')
            fields[path] = sha256('object')
            for (const key of Object.keys(value).sort()) walk(value[key], `${path}/${escapePath(key)}`, depth + 1)
        } else {
            if (!['undefined', 'string', 'number', 'boolean', 'bigint'].includes(typeof value)) fail('UNSUPPORTED_DATABASE_VALUE')
            fields[path] = sha256(typeof value + ':' + (Object.is(value, -0) ? '-0' : String(value)))
        }
    }
    walk(database, '')
    return fields
}

function scanReferences(database, entries) {
    const assets = new Set(), inlays = new Set(), cold = new Set()
    let externalReferences = 0
    function scan(value, key = '', depth = 0) {
        if (depth > 200) fail('DATABASE_TOO_DEEP')
        if (key === '_coldplugin' && isRecord(value)) {
            for (const id of Object.values(value)) if (typeof id === 'string' && id) cold.add(id)
        }
        if (typeof value === 'string') {
            if (value.startsWith('assets/')) assets.add(value)
            for (const match of value.matchAll(/\{\{(?:inlay|inlayed|inlayeddata)::([^}]+)\}\}/g)) inlays.add(match[1])
            if (/^https?:\/\//.test(value)) externalReferences++
            if (key === 'coldstorage' && value) cold.add(value)
        } else if (Array.isArray(value)) value.forEach((item) => scan(item, key, depth + 1))
        else if (isRecord(value)) for (const [childKey, item] of Object.entries(value)) scan(item, childKey, depth + 1)
    }
    scan(database)
    const inlayIds = new Set([...entries.keys()].filter((name) => name.startsWith('inlay/')).map((name) => {
        const suffix = name.slice(6)
        return suffix.includes('.') ? suffix.slice(0, suffix.lastIndexOf('.')) : suffix
    }))
    return {
        assetReferences: assets.size, inlayReferences: inlays.size, coldReferences: cold.size, externalReferences,
        // Backup writer emits asset basenames; runtime references use assets/.
        missingAssets: [...assets].filter((name) => !entries.has(name) && !entries.has(name.slice(7))).length,
        missingInlays: [...inlays].filter((id) => !inlayIds.has(id)).length,
        missingColdItems: [...cold].filter((id) => !entries.has(`coldstorage/${id}.json`) && !entries.has(`coldstorage_${id}.json`)).length,
    }
}

export function inspectBackup(bytes) {
    const entries = readEntries(bytes)
    const issues = []
    const entryHashes = Object.create(null)
    for (const [name, value] of entries) if (name !== 'database.risudat') entryHashes[name] = { bytes: value.length, sha256: sha256(value) }
    const base = { schemaVersion: SCHEMA_VERSION, source: { bytes: bytes.length, sha256: sha256(bytes) }, entries: entryHashes, issues }
    if (entries.has('encryption.risudat')) {
        issues.push({ code: 'ENCRYPTED_DATABASE' })
        return { ...base, inspectionComplete: false, database: null }
    }
    const payload = entries.get('database.risudat')
    if (!payload) fail('MISSING_DATABASE')
    const { database, format } = decodeDatabase(payload, issues)
    const fields = fingerprintDatabase(database)
    const counts = { characters: 0, chats: 0, messages: 0, hypaSummaries: 0, messagesWithoutTimestamp: 0 }
    for (const character of database.characters ?? []) {
        if (!isRecord(character)) { issues.push({ code: 'INVALID_CHARACTER' }); continue }
        counts.characters++
        for (const chat of character.chats ?? []) {
            counts.chats++
            if (!Array.isArray(chat?.message)) { issues.push({ code: 'CHAT_PAYLOAD_UNAVAILABLE' }); continue }
            counts.messages += chat.message.length
            counts.hypaSummaries += chat.hypaV3Data?.summaries?.length ?? 0
            counts.messagesWithoutTimestamp += chat.message.filter((message) => !own(message ?? {}, 'time')).length
        }
    }
    const references = scanReferences(database, entries)
    if (references.missingAssets || references.missingInlays || references.missingColdItems) issues.push({ code: 'MISSING_ATTACHMENT_OR_COLD_ITEM' })
    if (references.coldReferences) issues.push({ code: 'COLD_STORAGE_REQUIRES_HYDRATION' })
    if (references.externalReferences) issues.push({ code: 'EXTERNAL_REFERENCES_REQUIRE_REVIEW' })
    // This tool inventories backup contents; it never certifies effective
    // prompts, plugin execution, memory selection or successful migration.
    return { ...base, inspectionComplete: issues.length === 0, format, counts, references, database: { fields } }
}

export function compareManifests(before, after) {
    for (const manifest of [before, after]) {
        if (manifest.schemaVersion !== SCHEMA_VERSION || !manifest.database?.fields || !manifest.entries) fail('INCOMPARABLE_MANIFEST')
    }
    const changedFields = [], changedEntries = []
    function diff(left, right, result) {
        for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
            if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) result.push(key)
        }
    }
    diff(before.database.fields, after.database.fields, changedFields)
    diff(before.entries, after.entries, changedEntries)
    return {
        schemaVersion: SCHEMA_VERSION,
        equivalent: before.inspectionComplete === true && after.inspectionComplete === true && changedFields.length === 0 && changedEntries.length === 0,
        changedFields, changedEntries,
        inspectionComplete: before.inspectionComplete === true && after.inspectionComplete === true,
        // No automatic exclusions: even intentional normalization needs review.
    }
}
