import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '../../..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

describe('single-source globals.css native theming', () => {
  test('wires Tailwind v4 PostCSS config and canonical apps/app/styles/globals.css', () => {
    const postcss = read('apps/app/postcss.config.mjs')
    expect(postcss).toContain('@tailwindcss/postcss')

    const globals = read('apps/app/styles/globals.css')
    expect(globals).toContain("@import 'tailwindcss'")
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

  test('loads globals.css in every root layout (native, web, and static web)', () => {
    for (const layout of [
      'apps/app/routes/_layout.tsx',
      'apps/app/routes/_layout.web.tsx',
      'apps/app/web/_static.web.tsx',
    ]) {
      expect(read(layout)).toContain("import '../styles/globals.css'")
    }
    expect(existsSync(resolve(ROOT, 'apps/app/components/theme.css'))).toBe(false)
  })

  test('built-in kit surfaces inherit globals.css tokens instead of hardcoding overrides', () => {
    const welcome = read('packages/disposabl-kit/client/welcome/welcome.css')
    expect(welcome).not.toMatch(/\.mobile-light\s*\{[^}]*--app-background/)
    expect(welcome).not.toMatch(/\.mobile-dark\s*\{[^}]*--app-background/)
    expect(welcome).not.toContain('var(--accent)')

    const authWeb = read('packages/disposabl-kit/client/auth/Web.web.css')
    expect(authWeb).not.toMatch(/\.auth-dialog\s*\{[^}]*--app-background/)
    expect(authWeb).not.toMatch(/\.auth-dialog\s*\{[^}]*--app-foreground/)
    expect(authWeb).toContain('var(--card, var(--background')

    const content = read('packages/disposabl-kit/client/content/content.web.css')
    expect(content).not.toContain('--ds-')
    expect(content).toContain('var(--background')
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
