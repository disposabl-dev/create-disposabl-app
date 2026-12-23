import { describe, expect, test } from 'bun:test'
import { exposed } from '../server/lib/functions'

describe('exposed functions registry', () => {
  test('shares the same WeakMap instance via Symbol.for across duplicate module instances', () => {
    const key = Symbol.for('@disposabl/kit/exposed-functions')
    const shared = (globalThis as Record<symbol, unknown>)[key]
    expect(shared).toBe(exposed)
  })
})
