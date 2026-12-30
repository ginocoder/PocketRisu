#!/usr/bin/env node
import { createReadStream } from 'node:fs'
import { readFile, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { inspectBackup, compareManifests, InspectionError } from './migration/inspect.mjs'

const usage = 'Usage: node scripts/audit-migration.mjs inspect COPY.bin [--out NEW.json] | compare BEFORE.json AFTER.json [--out NEW.json]'
const args = process.argv.slice(2)
const command = args.shift()
const outAt = args.indexOf('--out')
let output
if (outAt !== -1) {
    output = args[outAt + 1]
    if (!output || outAt !== args.length - 2) { console.error(usage); process.exit(1) }
    args.splice(outAt, 2)
}
const MAX_INPUT_BYTES = 512 * 1024 * 1024
async function hashFile(path) {
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(path)) hash.update(bytes)
    return hash.digest('hex')
}
try {
    let report
    if (command === 'inspect' && args.length === 1) {
        const input = await open(args[0], 'r')
        let bytes
        try {
            const stat = await input.stat()
            if (!stat.isFile() || stat.size > MAX_INPUT_BYTES) throw new InspectionError('INPUT_TOO_LARGE_OR_NOT_FILE')
            bytes = await input.readFile()
            if (bytes.length > MAX_INPUT_BYTES) throw new InspectionError('INPUT_TOO_LARGE_OR_NOT_FILE')
        } finally { await input.close() }
        report = inspectBackup(bytes)
        const afterHash = await hashFile(args[0])
        if (afterHash !== report.source.sha256) throw new InspectionError('SOURCE_CHANGED_DURING_INSPECTION')
        report.source.unchangedAfterInspection = true
    } else if (command === 'compare' && args.length === 2) {
        report = compareManifests(...await Promise.all(args.map(async (path) => JSON.parse(await readFile(path, 'utf8')))))
    } else {
        console.error(usage); process.exit(1)
    }
    if (output) {
        // Refuse overwrite, including source paths and symlinks to them.
        const handle = await open(output, 'wx', 0o600)
        try { await handle.writeFile(JSON.stringify(report, null, 2) + '\n') }
        finally { await handle.close() }
    }
    // Routine terminal output contains neither raw content nor field/asset names.
    console.log(JSON.stringify(command === 'inspect' ? {
        source: report.source, inspectionComplete: report.inspectionComplete,
        counts: report.counts, references: report.references,
        issueCodes: [...new Set(report.issues.map((issue) => issue.code))],
    } : {
        equivalent: report.equivalent, inspectionComplete: report.inspectionComplete,
        changedFields: report.changedFields.length, changedEntries: report.changedEntries.length,
    }, null, 2))
    if (command === 'compare' ? !report.equivalent : !report.inspectionComplete) process.exitCode = 2
} catch (error) {
    // Do not echo parser errors, filenames or private content from failed input.
    console.error(JSON.stringify({ error: error instanceof InspectionError ? error.code : 'AUDIT_FAILED', systemCode: typeof error.code === 'string' ? error.code : undefined }))
    process.exitCode = 1
}
