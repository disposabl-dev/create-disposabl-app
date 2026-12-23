import type { RouteConfig } from 'one/routes'
import { accountPaths, changelogPaths, legalPaths, openApiPaths } from '@disposabl/kit/routes'
import { discoverContentPaths } from '../../packages/disposabl-kit/scripts/docs-build'

const { docsPaths, blogPaths } = discoverContentPaths()
const webRoutes = (paths: readonly string[], file: string) =>
  paths.map((path) => ({ kind: 'route' as const, path: path.slice(1), file }))

export default [
  {
    kind: 'layout',
    file: './layout.tsx',
    children: [
      { kind: 'dir', prefix: '', directory: './routes' },
      {
        kind: 'layout',
        file: './routes/_layout.web.tsx',
        children: webRoutes(accountPaths, './web/account.web.tsx'),
      },
      ...webRoutes(changelogPaths, './web/changelog.web.tsx'),
      ...webRoutes(legalPaths, './web/legal.web.tsx'),
      ...webRoutes(openApiPaths, './web/openapi.web.tsx'),
      ...webRoutes(docsPaths, './web/docs.web.tsx'),
      ...webRoutes(blogPaths, './web/blog.web.tsx'),
    ],
  },
] satisfies RouteConfig
