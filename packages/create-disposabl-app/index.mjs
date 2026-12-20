#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const usage = `Usage: create-disposabl-app [directory] [--platforms web,android,ios,macos,api] [--features authentication,billing]
Web is always included. Add Markdown files to docs/ or blog/ to enable /docs and /blog automatically. Use --features none to disable all optional features.`

function choose(input, allowed) {
  if (input === undefined || !input.trim()) return
  const selected = input
    .toLowerCase()
    .split(',')
    .map((item) => item.trim())
  for (const item of selected) {
    if (!allowed.includes(item))
      throw new Error(`Unknown option "${item}". Choose from ${allowed.join(', ')}.`)
  }
  return allowed.filter((item) => selected.includes(item))
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      platforms: { type: 'string' },
      features: { type: 'string' },
    },
  })
  if (values.help) {
    console.log(usage)
    process.exit(0)
  }
  const [directory = 'my-app'] = positionals
  if (!directory || positionals.length > 1) throw new Error(usage)
  const target = resolve(directory)
  if (existsSync(target) && readdirSync(target).length)
    throw new Error(`Directory is not empty: ${target}`)

  if (
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !process.env.CI &&
    values.platforms === undefined &&
    values.features === undefined
  ) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    try {
      values.platforms = await terminal.question('Platforms (web,android,ios,macos,api) [all]: ')
      values.features = await terminal.question(
        'Features (authentication,billing or none) [authentication]: ',
      )
    } finally {
      terminal.close()
    }
  }
  const platforms = choose(values.platforms, ['web', 'android', 'ios', 'macos', 'api'])
  const features =
    values.features?.trim().toLowerCase() === 'none'
      ? []
      : choose(values.features, ['authentication', 'billing'])
  mkdirSync(target, { recursive: true })
  const archive = fileURLToPath(new URL('./starter.tar', import.meta.url))
  execFileSync('tar', ['-xkf', archive], { cwd: target })
  if (platforms || features) {
    const file = resolve(target, 'disposabl.json')
    const config = JSON.parse(readFileSync(file, 'utf8'))
    if (platforms) config.platforms = [...new Set(['web', ...platforms])]
    if (features) config.features = features
    writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  }
  console.log(`Created ${target}. Run bun install in that directory to get started.`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
