import { OpenApiPage } from '../openapi/OpenApi.web'
import type { loadOpenApiRoute } from './load-openapi'
import { Head } from 'one'
import type { ContentRouteProps } from './types'

export function OpenApiRoute({ data, appName, logo }: ContentRouteProps<typeof loadOpenApiRoute>) {
  const { document, hasDocs } = data
  const title = `API Reference · ${appName}`
  const description = document.description || `OpenAPI 3.1 HTTP API reference for ${appName}.`
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} />
        <link rel="alternate" type="application/json" href="/openapi.json" />
        <link rel="alternate" type="text/markdown" href="/openapi.md" />
        <link rel="alternate" type="text/plain" href="/llms.txt" />
      </Head>
      <OpenApiPage document={document} logo={logo} hasDocs={hasDocs} />
    </>
  )
}
