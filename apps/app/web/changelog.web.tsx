import { ChangelogPage } from '@disposabl/kit/client/changelog'
import { project } from '@disposabl/kit/features'
import { Head } from 'one'

export const hydrate = 'intent' as const

export default function ChangelogRoute() {
  return (
    <>
      <Head>
        <title>{`What’s new · ${project.name}`}</title>
        <meta name="description" content={`Latest updates and improvements to ${project.name}.`} />
        <link rel="alternate" type="text/markdown" href="/changelog.md" />
        <link rel="alternate" type="application/json" href="/changelog.json" />
        <link rel="alternate" type="text/markdown" href="/changelog-full.md" />
      </Head>
      <ChangelogPage />
    </>
  )
}
