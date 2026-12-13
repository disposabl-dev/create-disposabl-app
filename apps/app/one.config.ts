import type { OneProjectOptions } from 'one'
import { resolveApp } from '../../packages/disposabl-kit/one'
import project from '../../disposabl.json'
import { resolveSync, type BunPlugin } from 'bun'

// One follows Convex's source maps on native. Resolve its .js specifiers
// against the original TypeScript files just as Bun does on the web.
const convexImports: BunPlugin = {
  name: 'convex-imports',
  setup(build) {
    build.onResolve({ filter: /\.js$/ }, ({ importer, path, resolveDir }) => {
      if (importer.includes('/convex/src/')) return { path: resolveSync(path, resolveDir) }
    })
  },
}

export default {
  ...resolveApp(project).options,
  bun: { plugins: [convexImports] },
} satisfies OneProjectOptions
