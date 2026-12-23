import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
const { version, gitHead } = JSON.parse(readFileSync(0, 'utf8'))

function bumpSemver(current, bump) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(current)
  if (!match) throw new Error(`Invalid SemVer version: ${current}`)
  let major = Number(match[1])
  let minor = Number(match[2])
  let patch = Number(match[3])
  if (bump === 'major') {
    major += 1
    minor = 0
    patch = 0
  } else if (bump === 'minor') {
    minor += 1
    patch = 0
  } else {
    patch += 1
  }
  return `${major}.${minor}.${patch}`
}

function releaseType() {
  // The old 2.0.0 package predates this Git history and has no gitHead.
  if (version === '2.0.0') return 'major'
  if (!gitHead) throw new Error(`Missing gitHead for ${version}`)

  const messages = run('git', 'log', '-z', '--format=%B', `${gitHead}..HEAD`)
    .split('\0')
    .filter(Boolean)
  if (!messages.length) return // Already published, including on a workflow retry.

  const breaking = (message) =>
    /^\w+(\([^)]+\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message)
  if (messages.some(breaking)) return 'major'
  if (messages.some((message) => /^feat(\([^)]+\))?:/.test(message))) return 'minor'
  return 'patch'
}

const bump = releaseType()
if (bump) {
  const head = run('git', 'rev-parse', 'HEAD')
  const nextVersion = bumpSemver(version, bump)
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  writeFileSync('package.json', JSON.stringify({ ...pkg, version: nextVersion, gitHead: head }, null, 2) + '\n')
  console.log(`v${nextVersion}`)
}
