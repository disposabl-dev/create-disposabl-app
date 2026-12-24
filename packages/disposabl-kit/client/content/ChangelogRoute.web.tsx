import { ChangelogPage } from '../changelog/Changelog.web'
import type { loadChangelogRoute } from './load-changelog'
import { Head } from 'one'
import type { ContentRouteProps } from './types'

export function ChangelogRoute({
  data,
  appName,
  logo,
}: ContentRouteProps<typeof loadChangelogRoute>) {
  const { isFull, document, fullDocument, hasFullCommits, fullMarkdown } = data
  const title = `${isFull ? 'Full changelog' : 'What’s new'} · ${appName}`
  const description = isFull
    ? `Full deterministic repository changelog for ${appName}.`
    : `Latest updates and improvements to ${appName}.`
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} />
        <link
          rel="alternate"
          type="text/markdown"
          href={isFull ? '/changelog-full.md' : '/changelog.md'}
        />
        <link
          rel="alternate"
          type="application/json"
          href={isFull ? '/changelog-full.json' : '/changelog.json'}
        />
        {!isFull ? <link rel="alternate" type="text/markdown" href="/changelog-full.md" /> : null}
      </Head>
      <ChangelogPage
        defaultTechnical={isFull}
        document={document}
        fullDocument={fullDocument}
        hasFullCommits={hasFullCommits}
        fullMarkdown={fullMarkdown}
        logo={logo}
      />
    </>
  )
}
