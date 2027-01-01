import type { RouteConfig } from 'one/routes'
import { changelogPaths, getAccountPaths, getOpenApiPaths, legalPaths } from '@disposabl/kit/routes'
import { discoverContentPaths } from '@disposabl/kit/scripts/docs-build'
import { features } from './lib/features'

const { docsPaths, blogPaths } = discoverContentPaths()
const accountPaths = getAccountPaths(features)
const openApiPaths = getOpenApiPaths(features)
const webRoutes = (paths: readonly string[], file: string) =>
  paths.map((path) => ({ kind: 'route' as const, path: path.slice(1), file }))

const standaloneWeb = [
  ...webRoutes(changelogPaths, './web/changelog.web.tsx'),
  ...webRoutes(legalPaths, './web/legal.web.tsx'),
  ...webRoutes(openApiPaths, './web/openapi.web.tsx'),
  ...webRoutes(docsPaths, './web/docs.web.tsx'),
  ...webRoutes(blogPaths, './web/blog.web.tsx'),
]

const wrapStandaloneWeb = features.notificationsEnabled || features.analyticsEnabled

export default [
  {
    kind: 'layout',
    file: './layout.tsx',
    children: [
      { kind: 'dir', prefix: '', directory: './routes' },
      {
        kind: 'layout',
        file: './routes/_layout.web.tsx',
        children: [
          ...webRoutes(accountPaths, './web/account.web.tsx'),
          ...(wrapStandaloneWeb ? standaloneWeb : []),
        ],
      },
      ...(wrapStandaloneWeb ? [] : standaloneWeb),
    ],
  },
] satisfies RouteConfig
