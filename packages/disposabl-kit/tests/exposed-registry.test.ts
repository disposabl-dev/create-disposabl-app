import { describe, expect, test } from 'bun:test'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { v } from 'convex/values'

describe('exposed functions registry', () => {
  test('shares the same WeakMap instance and exposed metadata across duplicate module loads', async () => {
    const fileUrl = pathToFileURL(resolve(import.meta.dir, '../server/lib/functions.ts')).href
    const copyA = await import(`${fileUrl}?instance=a`)
    const copyB = await import(`${fileUrl}?instance=b`)

    expect(copyA.exposed).toBe(copyB.exposed)

    const builders = copyA.createExposedBuilders({
      internalQuery: (def: unknown) => ({ kind: 'query', def }),
      internalMutation: (def: unknown) => ({ kind: 'mutation', def }),
      internalAction: (def: unknown) => ({ kind: 'action', def }),
    })
    const fn = builders.internalQuery({
      platforms: true,
      ui: 'components/apps/AppsListView',
      args: { userId: v.id('users') },
      returns: v.null(),
      handler: async () => null,
    })

    expect(copyB.exposed.get(fn)).toMatchObject({
      kind: 'query',
      platforms: true,
      ui: 'components/apps/AppsListView',
    })
  })
})
