import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '../../..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

function findCssFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.one' || entry.name === '.git') {
      continue
    }
    const full = join(dir, entry.name)
    if (entry.isDirectory()) findCssFiles(full, out)
    else if (entry.name.endsWith('.css')) out.push(relative(ROOT, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

describe('single-source globals.css native theming', () => {
  test('wires Tailwind v4 PostCSS config and canonical apps/app/styles/globals.css', () => {
    const postcss = read('apps/app/postcss.config.mjs')
    expect(postcss).toContain('@tailwindcss/postcss')

    const globals = read('apps/app/styles/globals.css')
    expect(globals).toContain("@import 'tailwindcss'")
    expect(globals).toContain("@source '../../../packages/disposabl-kit/client'")
    expect(globals).toContain('color-scheme: light dark')
    expect(globals).toContain('@theme inline')
    expect(globals).toContain('html.t_light')
    expect(globals).toContain('html.t_dark')
    expect(globals).toContain('[popover]:not(:popover-open):not([data-open])')

    for (const token of [
      '--background',
      '--foreground',
      '--card',
      '--popover',
      '--primary',
      '--primary-foreground',
      '--secondary',
      '--muted',
      '--muted-foreground',
      '--accent',
      '--destructive',
      '--border',
      '--input',
      '--ring',
      '--radius',
      '--font-sans',
      '--font-display',
      '--font-mono',
    ]) {
      expect(globals).toContain(token)
    }
    expect(globals).not.toContain('--app-')
  })

  test('loads globals.css in every root layout and standalone web entry', () => {
    for (const entry of [
      'apps/app/routes/_layout.tsx',
      'apps/app/routes/_layout.web.tsx',
      'apps/app/web/_static.web.tsx',
      'apps/app/web/docs.web.tsx',
      'apps/app/web/blog.web.tsx',
      'apps/app/web/openapi.web.tsx',
    ]) {
      expect(read(entry)).toContain("import '../styles/globals.css'")
    }
    expect(existsSync(resolve(ROOT, 'apps/app/components/theme.css'))).toBe(false)
  })

  test('uses apps/app/styles/globals.css as the single CSS file across the entire repo', () => {
    expect(findCssFiles(ROOT)).toEqual(['apps/app/styles/globals.css'])

    const mcpBuilder = read('packages/disposabl-kit/scripts/build-mcp-apps.ts')
    expect(mcpBuilder).toContain('styles/globals.css')
    expect(mcpBuilder).toContain('@tailwindcss/postcss')
    expect(mcpBuilder).not.toContain('theme.css')
    expect(mcpBuilder).not.toContain('mcp-app.css')
  })

  test('ships AGENTS.md and .agents/skills/disposabl/SKILL.md with identity, 1024x1024 icon, and globals.css guidance', () => {
    expect(existsSync(resolve(ROOT, 'AGENTS.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, '.agents/skills/disposabl/SKILL.md'))).toBe(true)

    const agents = read('AGENTS.md')
    const skill = read('.agents/skills/disposabl/SKILL.md')
    expect(agents).toContain('.agents/skills/disposabl/SKILL.md')
    expect(agents).toContain('apps/app/styles/globals.css')
    expect(skill).toContain('1024 × 1024')
    expect(skill).toContain('apps/app/public/app-icon.png')
    expect(skill).toContain('apps/app/styles/globals.css')
  })
})
