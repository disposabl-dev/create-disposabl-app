#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [directory = 'my-app', ...extra] = process.argv.slice(2)
const usage = 'Usage: create-disposabl-app [directory] (default: my-app)'

if (directory === '--help' || directory === '-h') {
  console.log(usage)
  process.exit(0)
}
if (!directory || directory.startsWith('-') || extra.length) {
  console.error(usage)
  process.exit(1)
}

try {
  const target = resolve(directory)
  mkdirSync(target, { recursive: true })
  if (readdirSync(target).length) {
    throw new Error(`Directory is not empty: ${target}`)
  }

  const archive = fileURLToPath(new URL('./starter.tar', import.meta.url))
  execFileSync('tar', ['-xkf', archive], { cwd: target })
  console.log(`Created ${target}. Run bun install in that directory to get started.`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
