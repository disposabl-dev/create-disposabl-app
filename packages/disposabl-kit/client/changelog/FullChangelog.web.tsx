import fullChangelog from '../../changelog-full.generated'
import { ChangelogPage } from './Changelog.web'

export function FullChangelogPage() {
  return <ChangelogPage defaultTechnical fullDocument={fullChangelog} />
}
