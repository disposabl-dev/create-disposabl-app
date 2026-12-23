import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
const raw = readFileSync(0, 'utf8').trim()
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))

if (!raw) {
  const head = run('git', 'rev-parse', 'HEAD')
  run('npm', 'pkg', 'set', `version=${pkg.version}`, `gitHead=${head}`)
  console.log(`v${pkg.version}`)
  process.exit(0)
}

const { version, gitHead } = JSON.parse(raw)
if (!version) {
  const head = run('git', 'rev-parse', 'HEAD')
  run('npm', 'pkg', 'set', `version=${pkg.version}`, `gitHead=${head}`)
  console.log(`v${pkg.version}`)
  process.exit(0)
}

function releaseType() {
  if (!gitHead) return 'patch'
  const messages = run(
    'git',
    'log',
    '-z',
    '--format=%B',
    `${gitHead}..HEAD`,
    '--',
    '.',
  )
    .split('\0')
    .filter(Boolean)
  if (!messages.length) return

  const breaking = (message) =>
    /^\w+(\([^)]+\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message)
  if (messages.some(breaking)) return 'major'
  if (messages.some((message) => /^feat(\([^)]+\))?:/.test(message))) return 'minor'
  return 'patch'
}

const bump = releaseType()
if (bump) {
  const head = run('git', 'rev-parse', 'HEAD')
  run('npm', 'pkg', 'set', `version=${version}`, `gitHead=${head}`)
  console.log(run('npm', 'version', bump, '--no-git-tag-version'))
}
