import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const exclude = [
  '.github/review-kb',
  '.github/workflows/create-disposabl-app.yml',
  '.github/workflows/publish-kit.yml',
  '.greptile',
  'bun.lock',
  'packages/create-disposabl-app',
  'packages/disposabl-kit',
]

const kitPkg = JSON.parse(readFileSync(resolve('../disposabl-kit/package.json'), 'utf8'))
const kitVersion = process.env.DISPOSABL_KIT_VERSION?.trim() || kitPkg.version
writeFileSync(resolve('kit.json'), JSON.stringify({ version: kitVersion }, null, 2) + '\n')

// Keep dotfiles, binary files and executable bits intact through npm pack.
execFileSync(
  'git',
  [
    'archive',
    '--output',
    resolve('starter.tar'),
    'HEAD',
    '--',
    '.',
    ...exclude.map((path) => `:(exclude)${path}`),
  ],
  { cwd: '../..' },
)
