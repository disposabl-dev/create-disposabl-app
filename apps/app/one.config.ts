import { appScheme } from '@disposabl/kit/features'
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
  app: { name: project.name, scheme: appScheme },
  native: { app: { android: { applicationId: appScheme } } },
  bun: { plugins: [convexImports] },
  web: { defaultRenderMode: 'ssg' },
}
