import { DocsPage } from '../docs/Docs.web'
import type { loadDocsRoute } from './load-docs'
import { Head } from 'one'
import type { ContentRouteProps } from './types'

export function DocsRoute({ data, appName, logo }: ContentRouteProps<typeof loadDocsRoute>) {
  const { site, page, searchIndex } = data
  const title = `${page.title} · Docs · ${appName}`
  const description = page.description || `${page.title} documentation for ${appName}.`
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} />
        <link rel="alternate" type="text/markdown" href={page.mdHref} />
        <link rel="alternate" type="text/plain" href="/llms.txt" />
      </Head>
      <DocsPage site={site} page={page} logo={logo} initialSearchIndex={searchIndex} />
    </>
  )
}
