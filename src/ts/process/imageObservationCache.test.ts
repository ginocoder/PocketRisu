import { expect, test, vi } from 'vitest'
import { createImageObservationCache } from './imageObservationCache'

test('checks config once per turn, reuses descriptions across turns and invalidates changed bytes/config', async () => {
    let revision = 'one'
    const version = vi.fn(async () => revision)
    const cache = createImageObservationCache(version)
    const load = vi.fn(async () => 'Synthetic image observation')
    const turn = cache.beginTurn()
    await turn('image-A', load); await turn('image-B', load); await turn('image-A', load)
    expect(version).toHaveBeenCalledTimes(1); expect(load).toHaveBeenCalledTimes(2)
    expect(await cache.beginTurn()('image-A', load)).toBe('Synthetic image observation')
    expect(load).toHaveBeenCalledTimes(2)
    await cache.beginTurn()('changed-image-A', load); expect(load).toHaveBeenCalledTimes(3)
    revision = 'two'; await cache.beginTurn()('image-A', load); expect(load).toHaveBeenCalledTimes(4)
})
test('deduplicates concurrent observations, retries failures and bounds retained data', async () => {
    const cache = createImageObservationCache(async () => 'v', 1, 20)
    const load = vi.fn(async () => 'observation')
    const turn = cache.beginTurn()
    let release: (value: string) => void
    load.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const pending = Promise.all([turn('A', load), turn('A', load)])
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    release!('observation')
    await pending
    expect(load).toHaveBeenCalledTimes(1)
    await turn('B', load); await turn('A', load); expect(load).toHaveBeenCalledTimes(3)
    const failed = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue('valid')
    await expect(turn('C', failed)).rejects.toThrow('offline')
    await turn('C', failed); expect(failed).toHaveBeenCalledTimes(2)
    const oversized = vi.fn(async () => 'x'.repeat(21))
    await turn('D', oversized); await turn('D', oversized); expect(oversized).toHaveBeenCalledTimes(2)
    cache.clear(); await turn('C', failed); expect(failed).toHaveBeenCalledTimes(3)
})
test('failed configuration check never serves a stale observation', async () => {
    const version = vi.fn().mockResolvedValueOnce('v').mockRejectedValueOnce(Error('unauthorized'))
    const cache = createImageObservationCache(version)
    const load = vi.fn(async () => 'observation')
    await cache.beginTurn()('A', load)
    await expect(cache.beginTurn()('A', load)).rejects.toThrow('unauthorized')
    expect(load).toHaveBeenCalledTimes(1)
})

test('reports miss causes and stable session without exposing image identity or contents', async () => {
    let revision = 'one'
    const cache = createImageObservationCache(async () => revision, 2)
    const events: any[] = []
    const load = async () => 'description'
    await cache.beginTurn(event => events.push(event))('private-data-A', load, 'private-id')
    await cache.beginTurn(event => events.push(event))('private-data-A', load, 'private-id')
    revision = 'two'
    await cache.beginTurn(event => events.push(event))('private-data-A', load, 'private-id')
    await cache.beginTurn(event => events.push(event))('private-data-B', load, 'private-id')
    expect(events.map(event => event.reason)).toEqual(['first-seen', 'hit', 'config-changed', 'data-changed'])
    expect(new Set(events.map(event => event.session)).size).toBe(1)
    expect(events.map(event => event.turn)).toEqual([1, 2, 3, 4])
    expect(JSON.stringify(events)).not.toContain('private')
    expect(JSON.stringify(events)).not.toContain('description')
    const restarted: any[] = []
    await createImageObservationCache(async () => revision).beginTurn(event => restarted.push(event))('private-data-A', load)
    expect(restarted[0].session).not.toBe(events[0].session)
})
