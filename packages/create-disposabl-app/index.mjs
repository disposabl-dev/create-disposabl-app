#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const usage = `Usage: create-disposabl-app [directory] [--name "My App"] [--id com.owner.myapp] [--icon ./logo.png] [--platforms web,android,ios,macos,api] [--features authentication,billing]
Web is always included. Add Markdown files to docs/ or blog/ to enable /docs and /blog automatically. Use --features none to disable all optional features.`

const PACKAGE_ID_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){1,7}$/

function toDisplayName(dirName) {
  const words = dirName
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (!words.length) return 'My App'
  const titled = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
  return /^[a-zA-Z]/.test(titled) ? titled : `App ${titled}`
}

function toSlug(value) {
  return value.toLowerCase().match(/[a-z0-9]+/g)?.join('-') || 'my-app'
}

function defaultPackageId(slug) {
  const clean = slug.replace(/[^a-z0-9]/g, '').slice(0, 48) || 'app'
  const seg = /^[a-z]/.test(clean) ? clean : `a${clean}`
  return `dev.disposabl.${seg}`
}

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
      name: { type: 'string' },
      id: { type: 'string' },
      icon: { type: 'string' },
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

  const explicitId = values.id?.trim().toLowerCase()
  if (explicitId && !PACKAGE_ID_RE.test(explicitId)) {
    throw new Error(`Invalid package id "${values.id}". Use reverse-domain format like com.yourname.myapp.`)
  }
  const iconSource = values.icon ? resolve(values.icon) : undefined
  if (iconSource && !existsSync(iconSource)) {
    throw new Error(`Icon file not found: ${iconSource}`)
  }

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

  const file = resolve(target, 'disposabl.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  const appName = values.name?.trim() || toDisplayName(basename(target))
  const slug = toSlug(appName)
  config.name = appName
  config.id = explicitId || defaultPackageId(slug)
  config.scheme = slug
  if (platforms) config.platforms = [...new Set(['web', ...platforms])]
  if (features) config.features = features

  if (iconSource) {
    const ext = extname(iconSource).toLowerCase()
    const destName = ext === '.svg' ? 'app-icon.svg' : 'app-icon.png'
    copyFileSync(iconSource, resolve(target, 'apps/app/public', destName))
    if (ext === '.svg') config.icon = `./public/${destName}`
  }

  writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  console.log(`Created ${target} (${config.name} · ${config.id}). Run bun install in that directory to get started.`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
