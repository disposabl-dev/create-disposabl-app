#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const usage = `Usage: create-disposabl-app [directory] [--name "My App"] [--id com.owner.myapp] [--icon ./logo.png] [--platforms web,android,ios,macos,api] [--features authentication,payments,billing,notifications]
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

function isValidPng(path) {
  if (!existsSync(path)) return false
  const data = readFileSync(path)
  if (data.length < 24) return false
  return (
    data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    data.readUInt32BE(16) > 0 &&
    data.readUInt32BE(20) > 0
  )
}

function commandExists(cmd) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function rasterizeSvgToPng(svgPath, pngPath) {
  const workDir = mkdtempSync(join(tmpdir(), 'disposabl-icon-'))
  try {
    const outPng = join(workDir, 'app-icon.png')
    const attempts = []
    if (commandExists('rsvg-convert')) {
      attempts.push(() =>
        execFileSync('rsvg-convert', ['-w', '1024', '-h', '1024', svgPath, '-o', outPng], {
          stdio: 'ignore',
        }),
      )
    }
    if (commandExists('resvg')) {
      attempts.push(() =>
        execFileSync('resvg', ['-w', '1024', '-h', '1024', svgPath, outPng], { stdio: 'ignore' }),
      )
    }
    for (const chrome of ['google-chrome', 'chromium', 'chromium-browser']) {
      if (commandExists(chrome)) {
        attempts.push(() => {
          const htmlPath = join(workDir, 'icon.html')
          const svgUrl = pathToFileURL(svgPath).href
          writeFileSync(
            htmlPath,
            `<!doctype html><html><body style="margin:0;width:1024px;height:1024px;overflow:hidden;background:transparent"><img src="${svgUrl}" style="width:1024px;height:1024px;display:block"></body></html>`,
          )
          execFileSync(
            chrome,
            [
              '--headless=new',
              '--no-sandbox',
              '--disable-gpu',
              '--hide-scrollbars',
              '--force-device-scale-factor=1',
              '--window-size=1024,1024',
              '--default-background-color=00000000',
              `--screenshot=${outPng}`,
              pathToFileURL(htmlPath).href,
            ],
            { stdio: 'ignore', timeout: 30_000 },
          )
        })
        break
      }
    }
    if (commandExists('magick')) {
      attempts.push(() =>
        execFileSync(
          'magick',
          ['-background', 'none', '-density', '384', svgPath, '-resize', '1024x1024', outPng],
          { stdio: 'ignore' },
        ),
      )
    }
    if (commandExists('inkscape')) {
      attempts.push(() =>
        execFileSync(
          'inkscape',
          [svgPath, '--export-type=png', '--export-width=1024', '--export-height=1024', `--export-filename=${outPng}`],
          { stdio: 'ignore' },
        ),
      )
    }
    if (process.platform === 'darwin' && commandExists('qlmanage')) {
      attempts.push(() => {
        execFileSync('qlmanage', ['-t', '-s', '1024', '-o', workDir, svgPath], { stdio: 'ignore' })
        const rendered = join(workDir, `${basename(svgPath)}.png`)
        if (existsSync(rendered)) copyFileSync(rendered, outPng)
      })
    }
    for (const run of attempts) {
      try {
        run()
        if (isValidPng(outPng)) {
          copyFileSync(outPng, pngPath)
          return true
        }
      } catch {
        // Try next available SVG rasterizer.
      }
    }
    return false
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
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
  if (iconSource) {
    const iconExt = extname(iconSource).toLowerCase()
    if (iconExt !== '.png' && iconExt !== '.svg') {
      throw new Error(`Unsupported icon format "${iconExt || 'unknown'}". Use a 1024x1024 .png or .svg file.`)
    }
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
        'Features (authentication,payments,billing,notifications or none) [authentication]: ',
      )
    } finally {
      terminal.close()
    }
  }
  const platforms = choose(values.platforms, ['web', 'android', 'ios', 'macos', 'api'])
  const features =
    values.features?.trim().toLowerCase() === 'none'
      ? []
      : choose(values.features, ['authentication', 'payments', 'billing', 'notifications'])
  mkdirSync(target, { recursive: true })
  const archive = fileURLToPath(new URL('./starter.tar', import.meta.url))
  execFileSync('tar', ['-xkf', archive], { cwd: target })

  const kitMetaPath = fileURLToPath(new URL('./kit.json', import.meta.url))
  const kitVersion = existsSync(kitMetaPath)
    ? JSON.parse(readFileSync(kitMetaPath, 'utf8')).version
    : 'latest'
  const kitSpec = process.env.DISPOSABL_KIT_SPEC?.trim() || (kitVersion === 'latest' ? 'latest' : `^${kitVersion}`)
  for (const pkgRel of ['package.json', 'apps/app/package.json', 'packages/backend/package.json']) {
    const pkgPath = resolve(target, pkgRel)
    if (!existsSync(pkgPath)) continue
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    let changed = false
    for (const field of ['dependencies', 'devDependencies']) {
      if (pkg[field]?.['@disposabl/kit'] === 'workspace:*') {
        pkg[field]['@disposabl/kit'] = kitSpec
        changed = true
      }
    }
    if (changed) writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  }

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
    const publicDir = resolve(target, 'apps/app/public')
    const ext = extname(iconSource).toLowerCase()
    const pngPath = resolve(publicDir, 'app-icon.png')
    if (ext === '.svg') {
      const svgPath = resolve(publicDir, 'app-icon.svg')
      copyFileSync(iconSource, svgPath)
      if (rasterizeSvgToPng(svgPath, pngPath)) {
        config.icon = './public/app-icon.png'
      } else {
        config.icon = './public/app-icon.svg'
        console.warn(
          'Warning: could not rasterize app-icon.svg to apps/app/public/app-icon.png (no SVG rasterizer found). Replace apps/app/public/app-icon.png with a 1024x1024 PNG before shipping so web favicons and built-in screens do not show the default Disposabl icon.',
        )
      }
    } else {
      copyFileSync(iconSource, pngPath)
      config.icon = './public/app-icon.png'
    }
  }

  writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  console.log(`Created ${target} (${config.name} · ${config.id}). Run bun install in that directory to get started.`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
