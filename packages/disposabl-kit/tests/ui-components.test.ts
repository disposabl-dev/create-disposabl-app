import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cn, partClassName } from '../../../apps/app/lib/utils'

const ROOT = resolve(import.meta.dir, '../../..')
const UI_DIR = resolve(ROOT, 'apps/app/components/ui')

const ONE_UI_COMPONENTS = [
  'accordion.tsx',
  'alert-dialog.tsx',
  'button-group.tsx',
  'button.tsx',
  'checkbox.tsx',
  'collapsible.tsx',
  'context-menu.tsx',
  'date-field.tsx',
  'dialog.tsx',
  'dropdown-menu.tsx',
  'field.tsx',
  'input.tsx',
  'menubar.tsx',
  'popover.tsx',
  'progress.tsx',
  'radio-group.tsx',
  'select.tsx',
  'sheet.tsx',
  'slider.tsx',
  'spinner.tsx',
  'switch.tsx',
  'tabs.tsx',
  'textarea.tsx',
  'toast.tsx',
  'toggle-group.tsx',
  'toggle.tsx',
  'toolbar.tsx',
  'tooltip.tsx',
] as const

const DISPLAY_COMPONENTS = [
  'avatar.tsx',
  'badge.tsx',
  'card.tsx',
  'separator.tsx',
  'skeleton.tsx',
] as const

describe('app-owned Tailwind + one/ui components', () => {
  test('cn merges conflicting Tailwind utilities and partClassName supports state functions', () => {
    expect(cn('px-4 py-2 bg-primary', false && 'hidden', 'px-2 bg-card')).toBe('py-2 px-2 bg-card')

    const staticMerged = partClassName('rounded-lg bg-primary', 'bg-card')
    expect(staticMerged).toBe('rounded-lg bg-card')

    const fnMerged = partClassName<{ active: boolean }>('text-muted-foreground', (s) =>
      s.active ? 'text-foreground font-semibold' : undefined,
    )
    expect(typeof fnMerged).toBe('function')
    if (typeof fnMerged === 'function') {
      expect(fnMerged({ active: true })).toBe('text-foreground font-semibold')
      expect(fnMerged({ active: false })).toBe('text-muted-foreground')
    }
  })

  test('ships all 33 expected UI primitives with zero inline styles or non-One UI libraries', () => {
    const expected = [...ONE_UI_COMPONENTS, ...DISPLAY_COMPONENTS].sort()
    const actual = readdirSync(UI_DIR).sort()
    expect(actual).toEqual(expected)

    for (const file of ONE_UI_COMPONENTS) {
      const src = readFileSync(resolve(UI_DIR, file), 'utf8')
      expect(src).toContain("from 'one/ui'")
      expect(src).not.toContain('@radix-ui')
      expect(src).not.toContain('@base-ui')
      expect(src).not.toContain('style={{')
      expect(src).not.toContain('.css')
    }

    for (const file of DISPLAY_COMPONENTS) {
      const full = resolve(UI_DIR, file)
      expect(existsSync(full)).toBe(true)
      const src = readFileSync(full, 'utf8')
      expect(src).not.toContain('style={{')
      expect(src).not.toContain('.css')
    }
  })

  test('keeps auth, mobile settings, feedback, and MCP consent headless in kit with app-owned UIs', () => {
    const appOwnedScreens = [
      'apps/app/components/auth/AuthForm.tsx',
      'apps/app/components/auth/AuthPage.web.tsx',
      'apps/app/components/auth/McpConsentPage.web.tsx',
      'apps/app/components/auth/NativeAuthDialog.tsx',
      'apps/app/components/FeedbackDialog.tsx',
      'apps/app/components/SettingsSheet.tsx',
    ]
    for (const rel of appOwnedScreens) {
      const full = resolve(ROOT, rel)
      expect(existsSync(full)).toBe(true)
      const src = readFileSync(full, 'utf8')
      expect(src).not.toContain('style={{')
      expect(src).not.toContain('auth-overlay')
    }

    const removedKitUi = [
      'packages/disposabl-kit/client/Web.web.tsx',
      'packages/disposabl-kit/client/WebAccount.web.tsx',
      'packages/disposabl-kit/client/McpConsent.web.tsx',
      'packages/disposabl-kit/client/auth/Dialog.web.tsx',
      'packages/disposabl-kit/client/auth/Form.tsx',
      'packages/disposabl-kit/client/auth/Mobile.tsx',
      'packages/disposabl-kit/client/auth/Shell.tsx',
      'packages/disposabl-kit/client/auth/Shell.android.tsx',
      'packages/disposabl-kit/client/auth/Shell.macos.tsx',
      'packages/disposabl-kit/client/auth/Web.web.tsx',
      'packages/disposabl-kit/client/feedback/Dialog.web.tsx',
      'packages/disposabl-kit/client/feedback/Feedback.tsx',
    ]
    for (const rel of removedKitUi) {
      expect(existsSync(resolve(ROOT, rel))).toBe(false)
    }

    const headlessKitFiles = [
      'packages/disposabl-kit/client/auth/client.ts',
      'packages/disposabl-kit/client/auth/hooks.ts',
      'packages/disposabl-kit/client/auth/web.tsx',
      'packages/disposabl-kit/client/auth/native.tsx',
      'packages/disposabl-kit/client/feedback/index.ts',
      'packages/disposabl-kit/client/mcp-consent.ts',
    ]
    for (const rel of headlessKitFiles) {
      expect(existsSync(resolve(ROOT, rel))).toBe(true)
    }
  })
})
