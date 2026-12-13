import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
const { version, gitHead } = JSON.parse(readFileSync(0, 'utf8'))

function releaseType() {
  // The old 2.0.0 package predates this Git history and has no gitHead.
  if (version === '2.0.0') return 'major'
  if (!gitHead) throw new Error(`Missing gitHead for ${version}`)

  const messages = run('git', 'log', '-z', '--format=%B', `${gitHead}..HEAD`)
    .split('\0')
    .filter(Boolean)
  if (!messages.length) return // Already published, including on a workflow retry.

  const breaking = message =>
    /^\w+(\([^)]+\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message)
  if (messages.some(breaking)) return 'major'
  if (messages.some(message => /^feat(\([^)]+\))?:/.test(message))) return 'minor'
  return 'patch'
}

const bump = releaseType()
if (bump) {
  const head = run('git', 'rev-parse', 'HEAD')
  run('npm', 'pkg', 'set', `version=${version}`, `gitHead=${head}`)
  console.log(run('npm', 'version', bump, '--no-git-tag-version'))
}
