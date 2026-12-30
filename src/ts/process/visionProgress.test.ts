import { test, expect } from 'vitest'
import { get } from 'svelte/store'
import { beginVisionObservation, visionProgress } from './visionProgress'
test('tracks concurrent image work per chat and clears idempotently', () => {
    const a = beginVisionObservation('a'), b = beginVisionObservation('a'), c = beginVisionObservation('b')
    expect(get(visionProgress).get('a')).toBe(2)
    a(); a(); expect(get(visionProgress).get('a')).toBe(1)
    b(); expect(get(visionProgress).has('a')).toBe(false)
    expect(get(visionProgress).has('b')).toBe(true)
    c(); expect(get(visionProgress).size).toBe(0)
})
