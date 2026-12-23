import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const STARTER_APP_ID = 'dev.disposabl.starter'
export const STARTER_APP_ICON_SHA256 =
  '8f1e324b5a1865f0d56a120696fe2d3fae62802e4f176baa3840fb9693abdbe3'

const PACKAGE_ID_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){1,7}$/
const SCHEME_RE = /^[a-z][a-z0-9+.-]*$/
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const PNG_MAGIC = '89504e470d0a1a0a'

export interface IdentityCheckResult {
  ok: boolean
  isStarterTemplate: boolean
  name: string
  id: string
  scheme: string
  icon: {
    path: string
    exists: boolean
    validPng: boolean
    width: number
    height: number
    sha256: string
    isStarterIcon: boolean
  }
  errors: string[]
  warnings: string[]
}

export function validateAppIdentity(
  rootDir: string,
  opts: { strict?: boolean } = {},
): IdentityCheckResult {
  const errors: string[] = []
  const warnings: string[] = []

  const manifestPath = resolve(rootDir, 'disposabl.json')
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      isStarterTemplate: false,
      name: '',
      id: '',
      scheme: '',
      icon: {
        path: resolve(rootDir, 'apps/app/public/app-icon.png'),
        exists: false,
        validPng: false,
        width: 0,
        height: 0,
        sha256: '',
        isStarterIcon: false,
      },
      errors: [`Missing disposabl.json at ${manifestPath}`],
      warnings,
    }
  }

  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
  } catch (err) {
    return {
      ok: false,
      isStarterTemplate: false,
      name: '',
      id: '',
      scheme: '',
      icon: {
        path: resolve(rootDir, 'apps/app/public/app-icon.png'),
        exists: false,
        validPng: false,
        width: 0,
        height: 0,
        sha256: '',
        isStarterIcon: false,
      },
      errors: [`Invalid JSON in disposabl.json: ${err instanceof Error ? err.message : String(err)}`],
      warnings,
    }
  }

  const name = typeof manifest.name === 'string' ? manifest.name.trim() : ''
  const id = typeof manifest.id === 'string' ? manifest.id.trim() : ''
  const scheme = typeof manifest.scheme === 'string' ? manifest.scheme.trim() : ''
  const iconField = typeof manifest.icon === 'string' ? manifest.icon.trim() : './public/app-icon.png'
  const iconBg =
    typeof manifest.iconBackgroundColor === 'string' ? manifest.iconBackgroundColor.trim() : undefined

  const isStarterTemplate = !opts.strict && id === STARTER_APP_ID

  if (!name) {
    errors.push('disposabl.json: "name" must be a non-empty display name.')
  } else if (!/^[A-Za-z]/.test(name)) {
    errors.push(
      `disposabl.json: "name" ("${name}") must start with an ASCII letter so iOS and macOS native executable names compile cleanly.`,
    )
  }

  if (!id || !PACKAGE_ID_RE.test(id)) {
    errors.push(
      `disposabl.json: "id" ("${id}") must be a lowercase reverse-DNS bundle/package ID like "com.acme.myapp".`,
    )
  } else if (opts.strict && id === STARTER_APP_ID) {
    errors.push(
      `disposabl.json: "id" is still the starter placeholder "${STARTER_APP_ID}". Set a unique reverse-DNS bundle ID before building native targets.`,
    )
  }

  if (!scheme || !SCHEME_RE.test(scheme)) {
    errors.push(
      `disposabl.json: "scheme" ("${scheme}") must be a lowercase URL scheme starting with a letter (e.g. "myapp").`,
    )
  }

  if (iconBg !== undefined && !HEX_COLOR_RE.test(iconBg)) {
    errors.push(
      `disposabl.json: "iconBackgroundColor" ("${iconBg}") must be a valid hex color like "#F8F5EF".`,
    )
  }

  if (iconField && iconField !== './public/app-icon.png') {
    const resolvedIconField = resolve(rootDir, 'apps/app', iconField)
    if (!existsSync(resolvedIconField)) {
      errors.push(`disposabl.json: "icon" points to missing file "${iconField}".`)
    }
    if (!iconField.toLowerCase().endsWith('.png')) {
      warnings.push(
        `disposabl.json: "icon" is "${iconField}". Keep "./public/app-icon.png" (1024x1024 PNG) so iOS, macOS, Android, favicons, and built-in screens stay consistent.`,
      )
    }
  }

  const pngPath = resolve(rootDir, 'apps/app/public/app-icon.png')
  let exists = false
  let validPng = false
  let width = 0
  let height = 0
  let sha256 = ''
  let isStarterIcon = false

  if (!existsSync(pngPath)) {
    errors.push(
      'Missing apps/app/public/app-icon.png. Create a bespoke 1024x1024 opaque square PNG before building iOS, macOS, Android, or Web.',
    )
  } else {
    exists = true
    const buf = readFileSync(pngPath)
    sha256 = createHash('sha256').update(buf).digest('hex')
    isStarterIcon = sha256 === STARTER_APP_ICON_SHA256
    validPng = buf.length >= 24 && buf.subarray(0, 8).toString('hex') === PNG_MAGIC
    if (!validPng) {
      errors.push('apps/app/public/app-icon.png is not a valid PNG file.')
    } else {
      width = buf.readUInt32BE(16)
      height = buf.readUInt32BE(20)
      if (width !== height) {
        errors.push(
          `apps/app/public/app-icon.png must be square (got ${width}x${height}). Use 1024x1024 for iOS, macOS, and Android.`,
        )
      } else if (width < 1024) {
        errors.push(
          `apps/app/public/app-icon.png must be at least 1024x1024 (got ${width}x${height}) so iOS App Store, macOS .icns, and One native prebuild do not fail.`,
        )
      }
    }

    if (isStarterIcon) {
      if (isStarterTemplate) {
        warnings.push(
          'Template repository uses the default Disposabl starter icon; replace apps/app/public/app-icon.png in generated apps.',
        )
      } else {
        errors.push(
          'apps/app/public/app-icon.png is still the default Disposabl starter icon. Replace it with a bespoke 1024x1024 opaque square PNG for this app.',
        )
      }
    }
  }

  return {
    ok: errors.length === 0,
    isStarterTemplate,
    name,
    id,
    scheme,
    icon: { path: pngPath, exists, validPng, width, height, sha256, isStarterIcon },
    errors,
    warnings,
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const strict = args.includes('--strict')
  const json = args.includes('--json')
  const dirArg = args.find((a) => !a.startsWith('--'))
  const rootDir = dirArg ? resolve(dirArg) : resolve(import.meta.dir, '../../..')
  const result = validateAppIdentity(rootDir, { strict })

  if (json) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    console.log(
      `App identity OK: "${result.name}" (${result.id}, scheme=${result.scheme}) · icon ${result.icon.width}x${result.icon.height} (${result.icon.sha256.slice(0, 12)})`,
    )
    for (const w of result.warnings) console.warn(`Warning: ${w}`)
  } else {
    for (const e of result.errors) console.error(`Error: ${e}`)
    for (const w of result.warnings) console.warn(`Warning: ${w}`)
  }

  if (!result.ok) process.exit(1)
}
