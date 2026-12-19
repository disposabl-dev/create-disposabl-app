import { FullChangelogPage } from '@disposabl/kit/client/changelog-full'
import { project } from '@disposabl/kit/features'
import { Head } from 'one'

export const hydrate = 'intent' as const

export default function FullChangelogRoute() {
  return (
    <>
      <Head>
        <title>{`Full changelog · ${project.name}`}</title>
        <meta
          name="description"
          content={`Full deterministic repository changelog for ${project.name}.`}
        />
        <link rel="alternate" type="text/markdown" href="/changelog-full.md" />
        <link rel="alternate" type="application/json" href="/changelog-full.json" />
      </Head>
      <FullChangelogPage />
    </>
  )
}
