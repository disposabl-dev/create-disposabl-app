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

const usage = `Usage: create-disposabl-app [directory] [--name "My App"] [--id com.owner.myapp] [--icon ./logo.png] [--platforms web,android,ios,macos,api] [--features authentication,payments,billing,notifications,analytics]
Web is always included. Add Markdown files to docs/ or blog/ to enable /docs and /blog automatically. Analytics is omitted by default unless requested (and can be enabled after launch). Use --features none to disable all optional features.`

const PACKAGE_ID_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){1,7}$/
const RESERVED_APP_SLUGS = new Set(['disposabl', 'disposabl-app'])
const quoteShell = (v) =>
  /^[a-zA-Z0-9._/@:+][a-zA-Z0-9._/@:+-]*$/.test(v) ? v : `'${v.replaceAll("'", "'\\''")}'`
const toDisplayName = (dirName) => {
  const words = dirName
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (!words.length) return 'My App'
  const titled = words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')
  return /^[a-zA-Z]/.test(titled) ? titled : `App ${titled}`
}
const toSlug = (v) =>
  v
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.join('-') || 'my-app'
const defaultPackageId = (slug) => {
  const c = slug.replace(/[^a-z0-9]/g, '').slice(0, 48) || 'app'
  return `dev.disposabl.${/^[a-z]/.test(c) ? c : `a${c}`}`
}
const isValidPng = (p) => {
  if (!existsSync(p)) return false
  const d = readFileSync(p)
  return (
    d.length >= 24 &&
    d.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    d.readUInt32BE(16) > 0 &&
    d.readUInt32BE(20) > 0
  )
}
const hasCmd = (cmd) => {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function rasterizeSvgToPng(svgPath, pngPath) {
  const workDir = mkdtempSync(join(tmpdir(), 'disposabl-icon-')),
    out = join(workDir, 'app-icon.png')
  try {
    const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find(hasCmd)
    const cmds = [
      ['rsvg-convert', ['-w', '1024', '-h', '1024', svgPath, '-o', out]],
      ['resvg', ['-w', '1024', '-h', '1024', svgPath, out]],
      ['magick', ['-background', 'none', '-density', '384', svgPath, '-resize', '1024x1024', out]],
      [
        'inkscape',
        [
          svgPath,
          '--export-type=png',
          '--export-width=1024',
          '--export-height=1024',
          `--export-filename=${out}`,
        ],
      ],
    ]
    const steps = [
      ...cmds
        .filter(([c]) => hasCmd(c))
        .map(
          ([c, a]) =>
            () =>
              execFileSync(c, a, { stdio: 'ignore' }),
        ),
      ...(chrome
        ? [
            () => {
              const html = join(workDir, 'icon.html')
              writeFileSync(
                html,
                `<!doctype html><html><body style="margin:0;width:1024px;height:1024px;overflow:hidden;background:transparent"><img src="${pathToFileURL(svgPath).href}" style="width:1024px;height:1024px;display:block"></body></html>`,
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
                  `--screenshot=${out}`,
                  pathToFileURL(html).href,
                ],
                { stdio: 'ignore', timeout: 30_000 },
              )
            },
          ]
        : []),
      ...(process.platform === 'darwin' && hasCmd('qlmanage')
        ? [
            () => {
              execFileSync('qlmanage', ['-t', '-s', '1024', '-o', workDir, svgPath], {
                stdio: 'ignore',
              })
              const r = join(workDir, `${basename(svgPath)}.png`)
              if (existsSync(r)) copyFileSync(r, out)
            },
          ]
        : []),
    ]
    for (const run of steps) {
      try {
        run()
        if (isValidPng(out)) {
          copyFileSync(out, pngPath)
          return true
        }
      } catch {}
    }
    return false
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function choose(input, allowed, allowNone = false) {
  if (!input?.trim()) return
  const selected = input
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!selected.length) return
  if (allowNone && selected.includes('none')) {
    if (selected.some((i) => i !== 'none'))
      throw new Error('Cannot combine "none" with other features.')
    return []
  }
  for (const item of selected)
    if (!allowed.includes(item))
      throw new Error(`Unknown option "${item}". Choose from ${allowed.join(', ')}.`)
  return allowed.filter((i) => selected.includes(i))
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
      'allow-reserved-name': { type: 'boolean' },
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
  const appName = values.name?.trim() || toDisplayName(basename(target)),
    slug = toSlug(appName)
  if (!values['allow-reserved-name'] && RESERVED_APP_SLUGS.has(slug))
    throw new Error(
      `Refusing to name this app "${appName}": Disposabl is the platform, not your app's name. Choose a real product name with --name "Your App" (or pass --allow-reserved-name for intentional testing).`,
    )
  const explicitId = values.id?.trim().toLowerCase()
  if (explicitId && !PACKAGE_ID_RE.test(explicitId))
    throw new Error(
      `Invalid package id "${values.id}". Use reverse-domain format like com.yourname.myapp.`,
    )
  const iconSource = values.icon ? resolve(values.icon) : undefined
  if (iconSource && !existsSync(iconSource)) throw new Error(`Icon file not found: ${iconSource}`)
  if (iconSource && !['.png', '.svg'].includes(extname(iconSource).toLowerCase()))
    throw new Error(
      `Unsupported icon format "${extname(iconSource) || 'unknown'}". Use a 1024x1024 .png or .svg file.`,
    )

  if (
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !process.env.CI &&
    values.platforms === undefined &&
    values.features === undefined
  ) {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      values.platforms = await rl.question('Platforms (web,android,ios,macos,api) [all]: ')
      values.features = await rl.question(
        'Features (authentication,payments,billing,notifications,analytics or none) [authentication]: ',
      )
    } finally {
      rl.close()
    }
  }

  const platforms = choose(values.platforms, ['web', 'android', 'ios', 'macos', 'api'])
  const features = choose(
    values.features,
    ['authentication', 'payments', 'billing', 'notifications', 'analytics'],
    true,
  )
  mkdirSync(target, { recursive: true })
  execFileSync('tar', ['-xkf', fileURLToPath(new URL('./starter.tar', import.meta.url))], {
    cwd: target,
  })

  const kitMeta = fileURLToPath(new URL('./kit.json', import.meta.url))
  const kitVersion = existsSync(kitMeta)
    ? JSON.parse(readFileSync(kitMeta, 'utf8')).version
    : 'latest'
  const kitSpec =
    process.env.DISPOSABL_KIT_SPEC?.trim() ||
    (kitVersion === 'latest' ? 'latest' : `^${kitVersion}`)
  const pkgPaths = [
    resolve(target, 'package.json'),
    ...['apps', 'packages'].flatMap((d) => {
      const b = resolve(target, d)
      return existsSync(b)
        ? readdirSync(b)
            .map((n) => resolve(b, n, 'package.json'))
            .filter(existsSync)
        : []
    }),
  ]
  for (const pkgPath of pkgPaths) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    let changed = false
    for (const f of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'])
      if (pkg[f]?.['@disposabl/kit'] === 'workspace:*') {
        pkg[f]['@disposabl/kit'] = kitSpec
        changed = true
      }
    if (changed) writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
    if (readFileSync(pkgPath, 'utf8').includes('workspace:*'))
      throw new Error(`Unresolved workspace:* dependency in ${pkgPath}`)
  }

  const manifestFile = resolve(target, 'disposabl.json'),
    config = JSON.parse(readFileSync(manifestFile, 'utf8'))
  config.name = appName
  config.id = explicitId || defaultPackageId(slug)
  config.scheme = /^[a-z]/.test(slug) ? slug : `a${slug}`
  const RESERVED_CLI_BINS = new Set([
    'disposabl',
    'disposabl-kit',
    'convex',
    'turbo',
    'one',
    'peach',
    'e2e',
    'bun',
    'bunx',
    'node',
    'npm',
    'npx',
    'pnpm',
    'yarn',
    'git',
    'eslint',
    'prettier',
    'oxlint',
    'oxfmt',
    'tsc',
    'tsgo',
    'vite',
  ])
  const cliPkgName = `${config.scheme}-cli`,
    cliBin = RESERVED_CLI_BINS.has(config.scheme) ? `${config.scheme}-app` : config.scheme
  const cliPkgPath = resolve(target, 'packages/cli/package.json')
  if (existsSync(cliPkgPath)) {
    const cliPkg = JSON.parse(readFileSync(cliPkgPath, 'utf8'))
    cliPkg.name = cliPkgName
    cliPkg.bin = { [cliBin]: './index.mjs' }
    writeFileSync(cliPkgPath, JSON.stringify(cliPkg, null, 2) + '\n')
  }
  const platformsSpecPath = resolve(target, 'packages/backend/platforms.generated.json')
  if (existsSync(platformsSpecPath)) {
    const spec = JSON.parse(readFileSync(platformsSpecPath, 'utf8'))
    if (spec.app && typeof spec.app === 'object') {
      spec.app.name = appName
      spec.app.scheme = config.scheme
    }
    if (spec.cli && typeof spec.cli === 'object') {
      spec.cli.name = appName
      spec.cli.packageName = cliPkgName
      spec.cli.bin = cliBin
      spec.cli.scheme = config.scheme
    }
    writeFileSync(platformsSpecPath, JSON.stringify(spec, null, 2) + '\n')
  }
  if (platforms) config.platforms = [...new Set(['web', ...platforms])]
  if (features) config.features = features
  const targetNames = { ios: 'iOS', android: 'Android', macos: 'macOS', web: 'the web' }
  const resolvedTargets = ['ios', 'android', 'macos', 'web']
    .filter((p) => (config.platforms ?? ['web']).includes(p))
    .map((p) => targetNames[p])
  const targetPhrase =
    resolvedTargets.length <= 1
      ? (resolvedTargets[0] ?? 'the web')
      : `${resolvedTargets.slice(0, -1).join(', ')} and ${resolvedTargets[resolvedTargets.length - 1]}`
  config.description = `${appName} — built for ${targetPhrase}.`

  if (iconSource) {
    const publicDir = resolve(target, 'apps/app/public'),
      pngPath = resolve(publicDir, 'app-icon.png')
    // Remove starter Disposabl brand icons so custom --icon apps never inherit stale starter assets.
    for (const stale of [
      'app-icon-dark.png',
      'favicon.svg',
      'favicon-light.svg',
      'favicon-dark.svg',
      'favicon.ico',
      'apple-touch-icon.png',
    ])
      rmSync(resolve(publicDir, stale), { force: true })
    delete config.iconDark
    if (extname(iconSource).toLowerCase() === '.svg') {
      const svgPath = resolve(publicDir, 'app-icon.svg')
      copyFileSync(iconSource, svgPath)
      if (rasterizeSvgToPng(svgPath, pngPath)) {
        config.icon = './public/app-icon.png'
      } else {
        rmSync(pngPath, { force: true })
        config.icon = './public/app-icon.svg'
        console.warn(
          'Warning: could not rasterize app-icon.svg to PNG (no SVG rasterizer found). Removed starter app-icon.png and configured SVG fallback; replace with a 1024x1024 PNG before shipping.',
        )
      }
    } else {
      copyFileSync(iconSource, pngPath)
      config.icon = './public/app-icon.png'
    }
  }
  writeFileSync(manifestFile, JSON.stringify(config, null, 2) + '\n')
  const hasBun = hasCmd('bun')
  const installStep =
    target === process.cwd()
      ? 'bun install'
      : `cd ${directory.startsWith('-') ? '-- ' : ''}${quoteShell(directory)} && bun install`
  const cliRunner = hasBun ? 'bunx disposabl' : 'npx -y @disposabl/cli'
  const PROVISIONABLE_FEATURES = ['authentication', 'payments', 'notifications', 'analytics']
  const provisionFeatures = Array.isArray(config.features)
    ? PROVISIONABLE_FEATURES.filter((f) => config.features.includes(f))
    : null
  const includeFeaturesFlag =
    features !== undefined &&
    provisionFeatures !== null &&
    (provisionFeatures.length !== 1 || provisionFeatures[0] !== 'authentication')
  const analyticsRequested =
    Array.isArray(config.features) && config.features.includes('analytics')
  const createCmd = [
    `${cliRunner} apps create`,
    `--name ${quoteShell(config.name)}`,
    ...(Array.isArray(config.platforms) && config.platforms.length
      ? [`--platforms ${config.platforms.join(',')}`]
      : []),
    ...(includeFeaturesFlag
      ? [`--features ${provisionFeatures.length ? provisionFeatures.join(',') : quoteShell('[]')}`]
      : []),
  ].join(' ')
  const fallbackNote = hasBun
    ? '  (If `bun` is unavailable, run `npx disposabl ...` after install or `npx -y @disposabl/cli ...` anywhere.)'
    : '  Note: `bun` was not found in PATH. Install Bun (`curl -fsSL https://bun.sh/install | bash`) before `bun install` / `bun run dev`; the `npx -y @disposabl/cli` commands above work on Node.js right away (or `npx disposabl` after install).'
  console.log(
    [
      `Created ${target} (${config.name} · ${config.id}).`,
      '',
      'Next steps:',
      `  1. ${installStep}${hasBun ? '' : '  # requires Bun: curl -fsSL https://bun.sh/install | bash'}`,
      `  2. Check Disposabl auth: \`${cliRunner} whoami\` (or \`${cliRunner} login status\`)`,
      `     If signed out, run \`${cliRunner} login\` (approve from any device) — or use one-click Sign in inside Disposabl Canvas when you run \`bun run dev\`.`,
      '  3. Read AGENTS.md and node_modules/@disposabl/kit/docs/get-started.md, then lock final identity/platforms in disposabl.json.',
      `  4. Provision the app before writing backend or UI code (update --name/--platforms${includeFeaturesFlag ? '/--features' : ''} below if you edited disposabl.json):`,
      `     ${createCmd}`,
      ...(analyticsRequested
        ? [
            `     Analytics requested: connect PostHog in Disposabl (or run \`${cliRunner} analytics enable --app ${quoteShell(slug)}\`) to provision PostHog tokens and streams automatically.`,
          ]
        : []),
      '  5. Run `bun run dev` to launch your app and Disposabl Canvas (one-click Sign in for the CLI, live all-platform preview, and visual comments).',
      fallbackNote,
    ].join('\n'),
  )
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
