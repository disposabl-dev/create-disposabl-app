import { entryBodyMarkdown, formatFullChangelogMd } from '../changelog/helpers'
import type { ChangelogEntry } from '../changelog/types'
import { collectChangelogs } from '../../scripts/changelog-build'
import { renderMarkdown } from 'one/markdown'
import { watchFile } from 'one'

async function renderEntryBodies(entries: readonly ChangelogEntry[]) {
  return Promise.all(
    entries.map(async ({ body: _ignored, ...entry }) => {
      const md = entryBodyMarkdown(entry)
      return { ...entry, body: md ? (await renderMarkdown(md)).content : undefined }
    }),
  )
}

async function renderDays<Day extends { entries: ChangelogEntry[] }>(days: Day[]) {
  return Promise.all(
    days.map(async ({ entries, ...day }) => ({
      ...day,
      entries: await renderEntryBodies(entries),
    })),
  )
}

export async function loadChangelogRoute(path: string) {
  watchFile('../../CHANGELOG.md')
  watchFile('../../.changelog')
  const isFull = path === '/changelog-full' || path.startsWith('/changelog-full/')
  const { changelog, fullChangelog } = collectChangelogs('../..')
  const [days, fullDays] = await Promise.all([
    renderDays(changelog.days),
    isFull ? renderDays(fullChangelog.days) : null,
  ])
  return {
    isFull,
    document: { ...changelog, days },
    fullDocument: fullDays ? { ...fullChangelog, days: fullDays } : null,
    hasFullCommits: fullChangelog.totalCommits > 0,
    fullMarkdown: isFull ? formatFullChangelogMd(fullChangelog) : undefined,
  }
}
