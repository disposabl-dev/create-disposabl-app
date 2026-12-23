import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
const raw = readFileSync(0, 'utf8').trim()
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))

function hasCommit(sha) {
  if (!sha) return false
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function isAncestor(sha) {
  if (!hasCommit(sha)) return false
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function classifyBump(messages) {
  const breaking = (message) =>
    /^\w+(\([^)]+\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message)
  if (messages.some(breaking)) return 'major'
  if (messages.some((message) => /^feat(\([^)]+\))?:/.test(message))) return 'minor'
  return 'patch'
}

const head = run('git', 'rev-parse', 'HEAD')
const parsed = raw ? JSON.parse(raw) : {}
const publishedVersion = typeof parsed.version === 'string' && parsed.version ? parsed.version : undefined
const gitHead = typeof parsed.gitHead === 'string' && parsed.gitHead ? parsed.gitHead : undefined

if (!publishedVersion) {
  run('npm', 'pkg', 'set', `version=${pkg.version}`, `gitHead=${head}`)
  console.log(`v${pkg.version}`)
  process.exit(0)
}

if (gitHead === head) {
  process.exit(0)
}

let messages = []
if (isAncestor(gitHead)) {
  messages = run('git', 'log', '-z', '--format=%B', `${gitHead}..HEAD`, '--', '.')
    .split('\0')
    .filter(Boolean)
} else if (hasCommit('HEAD~1')) {
  // Handle squash-merged or pre-merge publishes whose gitHead is not an ancestor of HEAD.
  messages = run('git', 'log', '-z', '--format=%B', 'HEAD~1..HEAD', '--', '.')
    .split('\0')
    .filter(Boolean)
} else {
  messages = run('git', 'log', '-z', '-n', '1', '--format=%B', '--', '.')
    .split('\0')
    .filter(Boolean)
}

if (!messages.length) {
  process.exit(0)
}

const bump = classifyBump(messages)
run('npm', 'pkg', 'set', `version=${publishedVersion}`, `gitHead=${head}`)
console.log(run('npm', 'version', bump, '--no-git-tag-version'))
