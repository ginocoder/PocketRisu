import { it, expect } from 'vitest'
import Database from 'better-sqlite3'
const { createCharacterJobs } = require('./headless-jobs.cjs')

it('bounds persistence retries without repeating inference and retains the checkpoint', async () => {
    const db = new Database(':memory:'); let time = 1000; let calls = 0; let commits = 0
    const jobs = createCharacterJobs({ db, now: () => time,
        prepare: async () => ({ revision: 'r1' }), generate: async () => { calls++; return { message: 'synthetic' } },
        commit: async () => { commits++; throw Error('disk failure') },
    })
    try {
        jobs.submit({ id: 'j', characterId: 'c', chatId: 't' }); await jobs.tick(); await jobs.tick()
        expect(commits).toBe(1)
        for (let n = 0; n < 4; n++) { time = (db.prepare('SELECT next_at FROM character_jobs').get() as any).next_at + 1; await jobs.tick() }
        expect(jobs.get('j')).toMatchObject({ state: 'commit-failed', errorCode: 'COMMIT_FAILED' })
        expect((db.prepare('SELECT checkpoint FROM character_jobs').get() as any).checkpoint).toContain('synthetic')
        time += 3600_000; await jobs.tick(); expect(calls).toBe(1); expect(commits).toBe(5)
    } finally { db.close() }
})

it('cancels in-flight generation and never repeats an interrupted provider call', async () => {
    const db = new Database(':memory:'); let calls = 0; let commits = 0
    let jobs: any
    const args = { db, prepare: async () => ({ revision: 'r1' }), generate: async () => { calls++; jobs.cancel('j'); return {} }, commit: async () => { commits++ } }
    jobs = createCharacterJobs(args)
    try {
        jobs.submit({ id: 'j', characterId: 'c', chatId: 't' }); await jobs.tick()
        expect(jobs.get('j').state).toBe('cancelled'); expect(commits).toBe(0)
        db.prepare("UPDATE character_jobs SET state = 'generating' WHERE id = 'j'").run()
        const recovered = createCharacterJobs(args); recovered.recover(); await recovered.tick()
        expect(recovered.get('j').state).toBe('uncertain'); expect(calls).toBe(1)
    } finally { db.close() }
})

it('shares the scheduler chat lease before preparation or paid inference', async () => {
    const db = new Database(':memory:'); let time = 1000; let calls = 0
    const jobs = createCharacterJobs({ db, now: () => time, prepare: async () => { calls++; return { revision: 'r1' } }, generate: async () => ({}),
        commit: async ({ markCommitted }: any) => db.transaction(markCommitted)(),
    })
    try {
        jobs.submit({ id: 'j', characterId: 'c', chatId: 't' })
        db.prepare('INSERT INTO proactive_leases VALUES (?, ?, ?)').run(JSON.stringify(['c', 't']), 'scheduler-owner', 2000)
        await jobs.tick(); expect(calls).toBe(0); expect(jobs.get('j').state).toBe('pending')
        time = 2001; await jobs.tick(); expect(calls).toBe(1); expect(jobs.get('j').state).toBe('committed')
        expect(db.prepare('SELECT * FROM proactive_leases').all()).toEqual([])
    } finally { db.close() }
})
