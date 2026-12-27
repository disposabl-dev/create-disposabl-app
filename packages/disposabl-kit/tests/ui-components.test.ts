import { describe, expect, mock, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createElement as h } from 'react'
import { cn, partClassName } from '../../../apps/app/lib/utils'

const noopComponent = () => null
mock.module('one/ui', () => ({
  AlertDialog: {
    Root: noopComponent,
    Trigger: noopComponent,
    Viewport: noopComponent,
    Backdrop: noopComponent,
    Popup: noopComponent,
    Title: noopComponent,
    Description: noopComponent,
    Close: noopComponent,
  },
  Button: noopComponent,
  Dialog: {
    Root: noopComponent,
    Trigger: noopComponent,
    Viewport: noopComponent,
    Backdrop: noopComponent,
    Popup: noopComponent,
    Title: noopComponent,
    Description: noopComponent,
    Close: noopComponent,
    useDialogPresentation: () => 'modal',
    useDialogScrollIntoView: () => {},
  },
}))

const {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  extractNativeAlertParts,
} = await import('../../../apps/app/components/ui/alert-dialog')
const { Button } = await import('../../../apps/app/components/ui/button')
const { clampDateToRange, isDateWithinRange, stepTimeField } = await import(
  '../../../apps/app/components/ui/date-field.android'
)
import {
  buildAreaPath,
  buildAreaSubpaths,
  buildDonutArcs,
  buildLinePath,
  buildLineSubpaths,
  computeAxisLabelIndices,
  computeHeatmapLevels,
  computeLineHitRegions,
  computeScale,
  formatChartNumber,
} from '../../../apps/app/components/ui/chart'
import { nextRollState } from '../../../apps/app/components/ui/rolling-number'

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
  'copy-button.tsx',
  'date-field.android.tsx',
  'date-field.tsx',
  'dialog.tsx',
  'dropdown-menu.tsx',
  'field.tsx',
  'hold-button.tsx',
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
  'chart.tsx',
  'checkmark-draw.tsx',
  'rolling-number.tsx',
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

  test('ships all 39 expected UI primitives with zero inline styles or non-One UI libraries', () => {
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

  test('wires micro-interactions, reduced-motion safety, and removes decorative starter badges', () => {
    const tabs = readFileSync(resolve(UI_DIR, 'tabs.tsx'), 'utf8')
    expect(tabs).toContain('<TabsIndicator />')
    expect(tabs).toContain('child.type === Fragment')
    expect(tabs).not.toContain('data-[active]:bg-card')

    const holdButton = readFileSync(resolve(UI_DIR, 'hold-button.tsx'), 'utf8')
    expect(holdButton).toContain('if (disabled) cancelHold()')
    expect(holdButton).toContain('HOLD_DURATION_CLASSES')
    expect(holdButton).toContain('motion-reduce:transition-none')
    expect(holdButton).toContain('motion-reduce:data-[holding]:opacity-100')

    const tooltip = readFileSync(resolve(UI_DIR, 'tooltip.tsx'), 'utf8')
    expect(tooltip).toContain('export function TooltipProvider')
    expect(tooltip).toContain('data-[instant]:duration-0')
    expect(tooltip).toContain('transition-[opacity,scale,transform]')

    const toast = readFileSync(resolve(UI_DIR, 'toast.tsx'), 'utf8')
    expect(toast).toContain('data-toast-deck')
    expect(toast).toContain('data-toast-index')
    expect(toast).toContain('transition-[transform,translate,scale,opacity,margin]')

    for (const popFile of ['dropdown-menu.tsx', 'popover.tsx', 'select.tsx', 'context-menu.tsx']) {
      const src = readFileSync(resolve(UI_DIR, popFile), 'utf8')
      expect(src).toContain('starting:scale-[0.96]')
      expect(src).toContain('transition-[opacity,scale,transform]')
      expect(src).toContain('data-[side=bottom]:origin-top')
      expect(src).toContain('motion-reduce:transition-none')
    }

    for (const modalFile of ['dialog.tsx', 'alert-dialog.tsx', 'sheet.tsx']) {
      const src = readFileSync(resolve(UI_DIR, modalFile), 'utf8')
      expect(src).toContain('starting:opacity-0')
      expect(src).toContain('motion-reduce:transition-none')
      expect(src).not.toContain('backdrop-filter')
      expect(src).not.toContain('backdrop-blur')
    }

    expect(readFileSync(resolve(UI_DIR, 'alert-dialog.tsx'), 'utf8')).toContain(
      'transition-[opacity,scale,transform]',
    )
    expect(readFileSync(resolve(UI_DIR, 'dialog.tsx'), 'utf8')).toContain(
      'transition-[opacity,scale,translate,transform]',
    )
    expect(readFileSync(resolve(UI_DIR, 'sheet.tsx'), 'utf8')).toContain(
      'transition-[opacity,translate,transform]',
    )

    const authForm = readFileSync(resolve(ROOT, 'apps/app/components/auth/AuthForm.tsx'), 'utf8')
    expect(authForm).not.toContain('>Active<')
    expect(authForm).not.toContain('h-10 w-10')
    expect(authForm).not.toContain('font-bold')
    expect(authForm).not.toContain('rounded-xl border border-border bg-muted/')

    const authPage = readFileSync(
      resolve(ROOT, 'apps/app/components/auth/AuthPage.web.tsx'),
      'utf8',
    )
    expect(authPage).toContain("'Your account'")
    expect(authPage).toContain('onSignedInChange')

    const nativeAuthDialog = readFileSync(
      resolve(ROOT, 'apps/app/components/auth/NativeAuthDialog.tsx'),
      'utf8',
    )
    expect(nativeAuthDialog).toContain('flex flex-wrap items-center justify-center gap-1.5')
    expect(nativeAuthDialog).toContain('min-h-11 px-1.5 text-xs')
    expect(nativeAuthDialog).not.toContain('sm:min-h-0')

    const settingsSheet = readFileSync(
      resolve(ROOT, 'apps/app/components/SettingsSheet.tsx'),
      'utf8',
    )
    expect(settingsSheet).toContain('min-h-[72px] w-full items-center justify-between gap-3.5 rounded-xl px-4 py-3 text-left sm:min-h-[72px]')
    expect(settingsSheet).toContain('min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12')

    const feedbackDialog = readFileSync(
      resolve(ROOT, 'apps/app/components/FeedbackDialog.tsx'),
      'utf8',
    )
    expect(feedbackDialog).toContain('h-11 w-11')
    expect(feedbackDialog).not.toContain('h-4 w-4')

    const paymentsPanel = readFileSync(
      resolve(ROOT, 'apps/app/components/PaymentsPanel.tsx'),
      'utf8',
    )
    expect(paymentsPanel).toContain('(offersLoading || offers === undefined) && !offersFailed')
    expect(paymentsPanel).toContain('min-h-11 w-full sm:min-h-11')
    expect(paymentsPanel).toContain('min-h-11 shrink-0 tabular-nums sm:min-h-11')

    const mcpConsent = readFileSync(
      resolve(ROOT, 'apps/app/components/auth/McpConsentPage.web.tsx'),
      'utf8',
    )
    expect(mcpConsent).not.toContain('MCP Connection')
    expect(mcpConsent).toContain('tracking-[0.18em] text-foreground tabular-nums')

    const checkmark = readFileSync(resolve(UI_DIR, 'checkmark-draw.tsx'), 'utf8')
    expect(checkmark).toContain('aria-labelledby')
    expect(checkmark).toContain('aria-hidden="true"')

    const rolling = readFileSync(resolve(UI_DIR, 'rolling-number.tsx'), 'utf8')
    expect(rolling).toContain('clearTimeout(timer)')
    expect(rolling).toContain('Object.is')
    expect(rolling).toContain('<span className="whitespace-pre">{prefix}</span>')
    expect(rolling).toContain('<span className="whitespace-pre">{suffix}</span>')

    const button = readFileSync(resolve(UI_DIR, 'button.tsx'), 'utf8')
    expect(button).toContain("default: 'min-h-11 px-4 py-2 text-sm sm:min-h-10'")
    expect(button).toContain("lg: 'min-h-12 rounded-lg px-6 text-base sm:min-h-11'")
    expect(button).toContain("icon: 'h-11 w-11 p-0 sm:h-10 sm:w-10'")
    expect(button).toContain("variant !== 'link'")
    expect(button).toContain('active:opacity-80')
    expect(button).toContain('disabled:opacity-50 data-[disabled]:opacity-50')
    expect(button).toContain('disabled:active:opacity-50')
    expect(button).toContain('data-[disabled]:active:opacity-50')
    expect(button).toContain('motion-reduce:transition-none')
    expect(button).not.toContain('active:scale-')

    const copyButton = readFileSync(resolve(UI_DIR, 'copy-button.tsx'), 'utf8')
    expect(copyButton).not.toContain('transition-colors')
    expect(copyButton).toContain('group-active/copy:scale-[0.96]')
    expect(copyButton).toContain('motion-reduce:group-active/copy:scale-100')

    expect(holdButton).toContain('group-data-[holding]/hold:scale-[0.97]')
    expect(holdButton).toContain('motion-reduce:group-data-[holding]/hold:scale-100')

    for (const disclosureFile of ['accordion.tsx', 'collapsible.tsx']) {
      const src = readFileSync(resolve(UI_DIR, disclosureFile), 'utf8')
      expect(src).toContain('grid-rows-[1fr]')
      expect(src).toContain('starting:grid-rows-[0fr]')
      expect(src).toContain('data-[closed]:grid-rows-[0fr]')
      expect(src).toContain('data-[closed]:invisible')
      expect(src).toContain('transition-[grid-template-rows,opacity,visibility,display]')
      expect(src).toContain('transition-discrete')
      expect(src).toContain('motion-reduce:transition-none')
    }

    const chartSrc = readFileSync(resolve(UI_DIR, 'chart.tsx'), 'utf8')
    expect(chartSrc).toContain('strokeLinecap="butt"')
    expect(chartSrc).toContain('dir="ltr"')
    expect(chartSrc).toContain('stroke-background')
    expect(chartSrc).toContain('stroke-foreground')
    expect(chartSrc).not.toContain('stroke="var(--')
    expect(chartSrc).not.toContain('<text')
  })

  test('chart geometry helpers produce clean scales, paths, hit regions, donut arcs, and heatmap tiers', () => {
    expect(computeScale([])).toEqual({ min: 0, max: 1, step: 1, ticks: [0, 1] })
    expect(computeScale([0, 0, Number.NaN])).toEqual({ min: 0, max: 1, step: 1, ticks: [0, 1] })

    const posScale = computeScale([12, 47, 83], { ticks: 4 })
    expect(posScale.min).toBe(0)
    expect(posScale.max).toBeGreaterThanOrEqual(83)
    expect(posScale.ticks.length).toBeGreaterThanOrEqual(2)
    expect(posScale.ticks[0]).toBe(0)

    const smallScale = computeScale([0.01, 0.04], { ticks: 3 })
    expect(smallScale.step).toBeLessThanOrEqual(0.02)
    expect(formatChartNumber(0.02, smallScale.step)).toBe('0.02')
    expect(formatChartNumber(0.04, smallScale.step)).toBe('0.04')
    expect(formatChartNumber(0.25, 0.25)).toBe('0.25')
    expect(formatChartNumber(0.025, 0.025)).toBe('0.025')
    expect(formatChartNumber(0.005)).toBe('0.005')

    const negScale = computeScale([-18, 22], { ticks: 4 })
    expect(negScale.min).toBeLessThanOrEqual(-18)
    expect(negScale.max).toBeGreaterThanOrEqual(22)

    expect(buildLinePath([])).toBe('')
    expect(
      buildLinePath([
        { x: 10, y: 20 },
        { x: 30, y: 5 },
      ]),
    ).toBe('M 10.00 20.00 L 30.00 5.00')
    expect(
      buildAreaPath(
        [
          { x: 10, y: 20 },
          { x: 30, y: 5 },
        ],
        100,
      ),
    ).toBe('M 10.00 20.00 L 30.00 5.00 L 30.00 100.00 L 10.00 100.00 Z')

    expect(
      buildLineSubpaths([
        { x: 0, y: 10 },
        { x: 10, y: 5 },
        null,
        { x: 30, y: 8 },
      ]),
    ).toEqual(['M 0.00 10.00 L 10.00 5.00', 'M 30.00 8.00'])
    expect(
      buildAreaSubpaths(
        [
          { x: 0, y: 10 },
          { x: 10, y: 5 },
          null,
          { x: 30, y: 8 },
        ],
        50,
      ),
    ).toEqual(['M 0.00 10.00 L 10.00 5.00 L 10.00 50.00 L 0.00 50.00 Z'])

    const twoPointHits = computeLineHitRegions(2, 8, 464)
    expect(twoPointHits).toEqual([
      { index: 0, x: 8, width: 232 },
      { index: 1, x: 240, width: 232 },
    ])
    const fourPointHits = computeLineHitRegions(4, 8, 464)
    expect(fourPointHits.reduce((sum, r) => sum + r.width, 0)).toBeCloseTo(464, 5)
    expect(fourPointHits[0]!.x).toBe(8)
    expect(fourPointHits[3]!.x + fourPointHits[3]!.width).toBeCloseTo(472, 5)

    expect(computeAxisLabelIndices(12, 5)).toEqual([0, 3, 6, 8, 11])
    expect(computeAxisLabelIndices(6, 5)).toEqual([0, 3, 5])
    expect(computeAxisLabelIndices(8, 5)).toEqual([0, 2, 4, 7])
    expect(computeAxisLabelIndices(1, 5)).toEqual([0])

    const zeroArcs = buildDonutArcs([{ value: 0 }, { value: -5 }], 50)
    expect(zeroArcs.every((a) => a.empty && a.share === 0)).toBe(true)

    const singleArc = buildDonutArcs([{ value: 42 }], 50, 6)
    expect(singleArc[0]?.share).toBe(1)
    expect(singleArc[0]?.length).toBeCloseTo(2 * Math.PI * 50, 2)

    const multiArcs = buildDonutArcs([{ value: 75 }, { value: 25 }], 50, 4)
    expect(multiArcs[0]?.share).toBeCloseTo(0.75, 5)
    expect(multiArcs[1]?.share).toBeCloseTo(0.25, 5)
    expect(multiArcs[0]!.length).toBeGreaterThan(multiArcs[1]!.length)

    // Verify tiny slices stay strictly inside their own angular allocation (zero overlap)
    const circum = 2 * Math.PI * 66
    const skewedArcs = buildDonutArcs([{ value: 99 }, { value: 1 }], 66, 3)
    expect(skewedArcs[1]!.length).toBeLessThanOrEqual(0.01 * circum)
    expect(skewedArcs[0]!.length).toBeLessThanOrEqual(0.99 * circum)

    expect(computeHeatmapLevels([{ value: 0 }, { value: 0 }])).toEqual([0, 0])
    expect(
      computeHeatmapLevels([
        { value: 0 },
        { value: -2 },
        { value: 1 },
        { value: 2 },
        { value: 3 },
        { value: 4 },
        { value: Number.NaN },
      ]),
    ).toEqual([0, 0, 1, 2, 3, 4, 0])
  })

  test('nextRollState derives up/down ticks deterministically and handles NaN cleanly', () => {
    const start = { prev: 100, direction: null, tick: 0 } as const
    expect(nextRollState(start, 100)).toBe(start)

    const up = nextRollState(start, 125)
    expect(up).toEqual({ prev: 125, direction: 'up', tick: 1 })

    const upAgain = nextRollState(up, 150)
    expect(upAgain).toEqual({ prev: 150, direction: 'up', tick: 2 })

    const down = nextRollState(upAgain, 90)
    expect(down).toEqual({ prev: 90, direction: 'down', tick: 3 })

    const nanInit = { prev: Number.NaN, direction: null, tick: 0 } as const
    expect(nextRollState(nanInit, Number.NaN)).toBe(nanInit)
    expect(nextRollState(up, Number.NaN)).toEqual({ prev: Number.NaN, direction: null, tick: 1 })
  })

  test('adapts native-backed one/ui controls for iOS and Android without fixed Web chrome or alert crashes', () => {
    const switchSrc = readFileSync(resolve(UI_DIR, 'switch.tsx'), 'utf8')
    expect(switchSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(switchSrc).toContain("process.env.ONE_PLATFORM === 'android'")
    expect(switchSrc).toContain('data-[checked]:translate-x-[calc(var(--dir,1)*1.25rem)]')
    expect(switchSrc).not.toContain('border-2 border-transparent')

    const sliderSrc = readFileSync(resolve(UI_DIR, 'slider.tsx'), 'utf8')
    expect(sliderSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(sliderSrc).toContain("process.env.ONE_PLATFORM === 'android'")

    const progressSrc = readFileSync(resolve(UI_DIR, 'progress.tsx'), 'utf8')
    expect(progressSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(progressSrc).toContain('data-[indeterminate]:animate-progress-indeterminate')
    expect(progressSrc).toContain('motion-reduce:animate-none')

    const globalsCss = readFileSync(resolve(ROOT, 'apps/app/styles/globals.css'), 'utf8')
    expect(globalsCss).toContain('@keyframes progress-indeterminate')
    expect(globalsCss).toContain('@utility animate-progress-indeterminate')

    const spinnerSrc = readFileSync(resolve(UI_DIR, 'spinner.tsx'), 'utf8')
    expect(spinnerSrc).toContain("color ?? 'currentColor'")
    expect(spinnerSrc).toContain("process.env.ONE_PLATFORM === 'android'")

    const tabsSrc = readFileSync(resolve(UI_DIR, 'tabs.tsx'), 'utf8')
    expect(tabsSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(tabsSrc).toContain("process.env.ONE_PLATFORM === 'android'")

    const toggleSrc = readFileSync(resolve(UI_DIR, 'toggle.tsx'), 'utf8')
    expect(toggleSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    const toggleGroupSrc = readFileSync(resolve(UI_DIR, 'toggle-group.tsx'), 'utf8')
    expect(toggleGroupSrc).toContain("process.env.ONE_PLATFORM === 'ios'")

    const selectSrc = readFileSync(resolve(UI_DIR, 'select.tsx'), 'utf8')
    expect(selectSrc).toContain("process.env.ONE_PLATFORM === 'ios'")

    const dateFieldSrc = readFileSync(resolve(UI_DIR, 'date-field.tsx'), 'utf8')
    expect(dateFieldSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    const dateFieldAndroidSrc = readFileSync(resolve(UI_DIR, 'date-field.android.tsx'), 'utf8')
    expect(dateFieldAndroidSrc).toContain('Intl.DateTimeFormat')
    expect(dateFieldAndroidSrc).toContain("dateStyle: 'full'")
    expect(dateFieldAndroidSrc).toContain('aria-label={formatFullDateLabel(viewYear, viewMonth, day)}')
    expect(dateFieldAndroidSrc).toContain('Select date')
    expect(dateFieldAndroidSrc).toContain("adjustTime('minute', 1)")
    expect(dateFieldAndroidSrc).toContain("adjustTime('minute', -1)")
    expect(dateFieldAndroidSrc).toContain('dir="ltr" className="flex items-center justify-center')
    expect(dateFieldAndroidSrc).toContain('aria-labelledby={ariaLabelledBy}')
    expect(dateFieldAndroidSrc).toContain('aria-describedby={ariaDescribedBy}')
    expect(dateFieldAndroidSrc).toContain('data-testid={testId}')
    expect(dateFieldAndroidSrc).toContain('open={dialogOpen}')
    expect(dateFieldAndroidSrc).toContain('if (disabled || readOnly) setOpen(false)')

    // stepTimeField wraps cleanly across midnight/hour boundaries and clears seconds
    const midnight = new Date(2026, 6, 15, 0, 0, 42)
    const hourBack = stepTimeField(midnight, 'hour', -1)
    expect(hourBack.getHours()).toBe(23)
    expect(hourBack.getSeconds()).toBe(0)
    const minuteBack = stepTimeField(midnight, 'minute', -1)
    expect(minuteBack.getHours()).toBe(0)
    expect(minuteBack.getMinutes()).toBe(59)
    const minuteForward = stepTimeField(new Date(2026, 6, 15, 10, 59, 12), 'minute', 1)
    expect(minuteForward.getHours()).toBe(10)
    expect(minuteForward.getMinutes()).toBe(0)

    const feedbackDialogSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/FeedbackDialog.tsx'),
      'utf8',
    )
    expect(feedbackDialogSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    const authFormSrc = readFileSync(resolve(ROOT, 'apps/app/components/auth/AuthForm.tsx'), 'utf8')
    expect(authFormSrc).toContain('className="text-current"')

    // DateField Android min/max validation and clamping helpers
    const minDate = new Date(2026, 11, 10, 9, 30, 0)
    const maxDate = new Date(2026, 11, 20, 17, 0, 0)
    expect(isDateWithinRange(new Date(2026, 11, 9, 23, 59), 'date', minDate, maxDate)).toBe(false)
    expect(isDateWithinRange(new Date(2026, 11, 10, 0, 0), 'date', minDate, maxDate)).toBe(true)
    expect(isDateWithinRange(new Date(2026, 11, 20, 23, 59), 'date', minDate, maxDate)).toBe(true)
    expect(isDateWithinRange(new Date(2026, 11, 21, 0, 0), 'date', minDate, maxDate)).toBe(false)
    expect(isDateWithinRange(new Date('invalid'), 'date', minDate, maxDate)).toBe(false)
    expect(isDateWithinRange(new Date(2026, 11, 15), 'date', maxDate, minDate)).toBe(false)

    const clampedLowDate = clampDateToRange(new Date(2026, 11, 1, 12, 0), 'date', minDate, maxDate)
    expect(clampedLowDate.getDate()).toBe(10)
    const clampedHighDate = clampDateToRange(
      new Date(2026, 11, 28, 12, 0),
      'date',
      minDate,
      maxDate,
    )
    expect(clampedHighDate.getDate()).toBe(20)

    expect(
      isDateWithinRange(new Date(2026, 11, 10, 9, 29), 'datetime-local', minDate, maxDate),
    ).toBe(false)
    expect(
      isDateWithinRange(new Date(2026, 11, 10, 9, 30), 'datetime-local', minDate, maxDate),
    ).toBe(true)
    expect(
      clampDateToRange(new Date(2026, 11, 10, 8, 0), 'datetime-local', minDate, maxDate).getTime(),
    ).toBe(minDate.getTime())
    expect(
      clampDateToRange(new Date(2026, 11, 20, 19, 0), 'datetime-local', minDate, maxDate).getTime(),
    ).toBe(maxDate.getTime())

    // Time mode compares time-of-day even when min/max live on a different calendar date
    const minTime = new Date(2000, 0, 1, 9, 30, 0)
    const maxTime = new Date(2000, 0, 1, 17, 0, 0)
    expect(isDateWithinRange(new Date(2026, 11, 27, 9, 29), 'time', minTime, maxTime)).toBe(false)
    expect(isDateWithinRange(new Date(2026, 11, 27, 14, 15), 'time', minTime, maxTime)).toBe(true)
    expect(isDateWithinRange(new Date(2026, 11, 27, 17, 1), 'time', minTime, maxTime)).toBe(false)
    const clampedTime = clampDateToRange(new Date(2026, 11, 27, 7, 10), 'time', minTime, maxTime)
    expect(clampedTime.getFullYear()).toBe(2026)
    expect(clampedTime.getHours()).toBe(9)
    expect(clampedTime.getMinutes()).toBe(30)

    const chartSrc = readFileSync(resolve(UI_DIR, 'chart.tsx'), 'utf8')
    expect(chartSrc).toContain('dir="ltr"')
    expect(chartSrc).toContain('opacity={dimmed ? 0.28 : 1}')

    for (const file of ['accordion.tsx', 'collapsible.tsx']) {
      const src = readFileSync(resolve(UI_DIR, file), 'utf8')
      expect(src).toContain("typeof className === 'function'")
      expect(src).toContain("typeof className === 'string'")
    }

    const onCancel = () => {}
    const onDelete = () => {}
    const extracted = extractNativeAlertParts([
      h(
        AlertDialogHeader,
        { key: 'h' },
        h(AlertDialogTitle, null, 'Delete account?'),
        h(AlertDialogDescription, null, 'This action cannot be undone.'),
      ),
      h('p', { key: 'e', role: 'alert' }, 'Network error'),
      h(
        AlertDialogFooter,
        { key: 'f' },
        h(AlertDialogCancel, { onClick: onCancel }, 'Cancel'),
        h(AlertDialogAction, { destructive: true, onClick: onDelete }, 'Delete'),
        h(Button, { variant: 'destructive', onClick: onDelete }, 'Force delete'),
      ),
    ])
    expect(extracted.title).toBe('Delete account?')
    expect(extracted.description).toBe('This action cannot be undone.\n\nNetwork error')
    expect(extracted.actions).toHaveLength(3)
    expect(extracted.actions[0]).toMatchObject({ cancel: true, onClick: onCancel })
    expect(extracted.actions[1]).toMatchObject({ destructive: true, onClick: onDelete })
    expect(extracted.actions[2]).toMatchObject({ destructive: true, onClick: onDelete })
  })

  test('compiles Tailwind v4 indeterminate progress animation, reduced-motion override, and nested RTL switch direction', async () => {
    const appRequire = createRequire(resolve(ROOT, 'apps/app/package.json'))
    const postcss = appRequire('postcss') as (plugins: unknown[]) => {
      process: (css: string, opts: { from: string }) => Promise<{ css: string }>
    }
    const tailwindcss = appRequire('@tailwindcss/postcss') as (opts: { base: string }) => unknown
    const cssPath = resolve(ROOT, 'apps/app/styles/globals.css')
    const result = await postcss([tailwindcss({ base: resolve(ROOT, 'apps/app') })]).process(
      readFileSync(cssPath, 'utf8'),
      { from: cssPath },
    )
    const css = result.css

    // Indeterminate progress variant compiles with animation and nested prefers-reduced-motion override
    expect(css).toMatch(
      /\.data-\\\[indeterminate\\\]\\:animate-progress-indeterminate\[data-indeterminate\]\s*\{[\s\S]*?animation:\s*progress-indeterminate\s+1\.2s[\s\S]*?@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?animation:\s*none/,
    )
    expect(css).toContain('@keyframes progress-indeterminate')

    // Inherited --dir custom property follows nearest [dir='ltr'] / [dir='rtl'] ancestor for nested directions
    expect(css).toMatch(/\[dir=['"]ltr['"]\]\s*\{[^}]*--dir:\s*1/)
    expect(css).toMatch(/\[dir=['"]rtl['"]\]\s*\{[^}]*--dir:\s*-1/)
    expect(css).toMatch(
      /\.data-\\\[checked\\\]\\:translate-x-\\\[calc\\\(var\\\(--dir\\,1\\\)\\\*1\\\.25rem\\\)\\\]\[data-checked\]\s*\{[^}]*--tw-translate-x:\s*calc\(var\(--dir,\s*1\)\s*\*\s*1\.25rem\)/,
    )
  })
})
