import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const exclude = [
  '.github/workflows/create-disposabl-app.yml',
  'packages/create-disposabl-app',
]

// Keep dotfiles, binary files and executable bits intact through npm pack.
execFileSync('git', [
  'archive', '--output', resolve('starter.tar'), 'HEAD', '--', '.',
  ...exclude.map(path => `:(exclude)${path}`),
], { cwd: '../..' })
