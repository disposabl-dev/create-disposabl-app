import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '../../..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

function findFiles(dir: string, predicate: (name: string) => boolean, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.one' || entry.name === '.git') {
      continue
    }
    const full = join(dir, entry.name)
    if (entry.isDirectory()) findFiles(full, predicate, out)
    else if (predicate(entry.name)) out.push(relative(ROOT, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

describe('single-source globals.css native theming', () => {
  test('wires Tailwind v4 PostCSS config and canonical apps/app/styles/globals.css', () => {
    const postcss = read('apps/app/postcss.config.mjs')
    expect(postcss).toContain('@tailwindcss/postcss')

    const globals = read('apps/app/styles/globals.css')
    expect(globals).toContain("@import 'tailwindcss'")
    expect(globals).toContain("@source '../node_modules/@disposabl/kit/client'")
    expect(globals).toContain('color-scheme: light dark')
    expect(globals).toContain('@theme inline')
    expect(globals).toContain('html.t_light')
    expect(globals).toContain('html.t_dark')
    expect(globals).toContain('[popover]:not(:popover-open):not([data-open])')
    expect(globals).toContain('.animate-error-shake')
    expect(globals).toContain('.animate-pulse-confirm')
    expect(globals).toContain('.animate-checkmark-draw')
    expect(globals).toContain('.animate-digit-roll-up')
    expect(globals).toContain('.animate-row-collapse')
    expect(globals).toContain('.animate-text-swap')
    expect(globals).toContain('prefers-reduced-motion: reduce')
    expect(globals).not.toContain('backdrop-filter')
    expect(globals).not.toContain('-webkit-')
    expect(globals).not.toContain('appearance:')
    expect(globals).not.toContain('scroll-behavior')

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
      '--success',
      '--warning',
      '--info',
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

  test('imports globals.css once in the root layout (apps/app/layout.tsx) rather than per-route', () => {
    const rootLayout = read('apps/app/layout.tsx')
    expect(rootLayout).toContain("import './styles/globals.css'")
    expect(read('apps/app/routes.ts')).toContain("file: './layout.tsx'")

    const appSourceFiles = findFiles(resolve(ROOT, 'apps/app'), (n) => /\.[cm]?[jt]sx?$/.test(n))
    const importers = appSourceFiles.filter((rel) => read(rel).includes('globals.css'))
    expect(importers).toEqual(['apps/app/layout.tsx'])

    expect(existsSync(resolve(ROOT, 'apps/app/components/theme.css'))).toBe(false)
    expect(existsSync(resolve(ROOT, 'apps/app/web/_static.web.tsx'))).toBe(false)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/client/welcome'))).toBe(false)
  })

  test('uses apps/app/styles/globals.css as the single CSS file across the entire repo', () => {
    expect(findFiles(ROOT, (n) => n.endsWith('.css'))).toEqual(['apps/app/styles/globals.css'])

    const mcpBuilder = read('packages/disposabl-kit/scripts/build-mcp-apps.ts')
    expect(mcpBuilder).toContain('styles/globals.css')
    expect(mcpBuilder).toContain('@tailwindcss/postcss')
    expect(mcpBuilder).not.toContain('theme.css')
    expect(mcpBuilder).not.toContain('mcp-app.css')

    const uiFiles = [
      ...findFiles(resolve(ROOT, 'apps/app'), (n) => /\.[cm]?[jt]sx?$/.test(n)),
      ...findFiles(resolve(ROOT, 'packages/disposabl-kit/client'), (n) => /\.[cm]?[jt]sx?$/.test(n)),
    ]
    const inlineStyleFiles = uiFiles.filter(
      (rel) => rel !== 'apps/app/components/AppLogo.tsx' && /style=\{\{/.test(read(rel)),
    )
    expect(inlineStyleFiles).toEqual([])
  })

  test('ships AGENTS.md and versioned packages/disposabl-kit/docs with get-started, what-to-use-when, and index guides', () => {
    expect(existsSync(resolve(ROOT, 'AGENTS.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/get-started.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/index.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/what-to-use-when.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/setup-and-theme.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/design-craft.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/workflow.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/code-review.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/payments.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, '.agents/skills/disposabl/SKILL.md'))).toBe(false)

    const agents = read('AGENTS.md')
    const getStarted = read('packages/disposabl-kit/docs/get-started.md')
    const indexDoc = read('packages/disposabl-kit/docs/index.md')
    const routing = read('packages/disposabl-kit/docs/what-to-use-when.md')
    const setupDoc = read('packages/disposabl-kit/docs/setup-and-theme.md')
    const craftDoc = read('packages/disposabl-kit/docs/design-craft.md')
    const workflowDoc = read('packages/disposabl-kit/docs/workflow.md')
    const reviewDoc = read('packages/disposabl-kit/docs/code-review.md')
    const paymentsDoc = read('packages/disposabl-kit/docs/payments.md')
    const verifyDoc = read('packages/disposabl-kit/docs/verify-and-ship.md')
    expect(agents).toContain('<!-- BEGIN:disposabl-agent-rules -->')
    expect(agents).toContain('<!-- END:disposabl-agent-rules -->')
    expect(agents).toContain('node_modules/@disposabl/kit/docs/what-to-use-when.md')
    expect(agents).toContain('node_modules/@disposabl/kit/docs/index.md')
    expect(indexDoc).toContain('design-craft.md')
    expect(indexDoc).toContain('workflow.md')
    expect(indexDoc).toContain('code-review.md')
    expect(indexDoc).toContain('payments.md')
    expect(routing).toContain('get-started.md')
    expect(routing).toContain('design-craft.md')
    expect(routing).toContain('workflow.md')
    expect(routing).toContain('code-review.md')
    expect(routing).toContain('payments.md')
    expect(getStarted).toContain('disposabl.json')
    expect(getStarted).toContain('<Tabs>')
    expect(getStarted).toContain('orientation')
    expect(getStarted).toContain('apps/app/public/app-icon.png')
    expect(getStarted).toContain('workflow.md')
    expect(getStarted).toContain('payments.md')
    expect(routing).toContain('setup-and-theme.md')
    expect(setupDoc).toContain('1024×1024')
    expect(setupDoc).toContain('apps/app/public/app-icon.png')
    expect(setupDoc).toContain('apps/app/styles/globals.css')
    expect(craftDoc).toContain('HoldButton')
    expect(craftDoc).toContain('PASS / REVISE')
    expect(workflowDoc).toContain('disposabl/<slug>')
    expect(workflowDoc).toContain('code-review.md')
    expect(workflowDoc).toContain('<!-- disposabl_code_review -->')
    expect(reviewDoc).toContain('Confidence Score:')
    expect(reviewDoc).toContain('<!-- disposabl_code_review -->')
    expect(reviewDoc).toContain('### Findings')
    expect(reviewDoc).toContain('### Comments Outside Diff')
    expect(reviewDoc).toContain('Human comments always come first')
    expect(reviewDoc).toContain('fresh subagent')
    expect(reviewDoc).toContain('<summary>Diagram</summary>')
    expect(reviewDoc).toContain('updates.runtimeVersion')
    expect(paymentsDoc).toContain('AUTUMN_SECRET_KEY')
    expect(paymentsDoc).toContain('users.storeToken')
    expect(paymentsDoc).toContain('payments checkout')
    expect(paymentsDoc).toContain('3.1.2')
    expect(verifyDoc).toContain('disposabl canvas')
    expect(verifyDoc).not.toContain('disposabl devices')
  })
})
