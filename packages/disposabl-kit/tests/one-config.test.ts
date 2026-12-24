import { describe, expect, test } from 'bun:test'
import { resolveFeatures } from '../features'
import { configurePayments, resolveApp } from '../one'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emailFlowPaths, getAccountPaths, getWebPaths } from '../routes'

const baseProject = {
  name: 'Focus Tasks',
  id: 'dev.disposabl.focustasks',
  scheme: 'focus-tasks',
}

describe('resolveApp', () => {
  test('uses disposabl.json platforms as the source of truth for targets', () => {
    const webOnly = resolveApp({ ...baseProject, platforms: ['web'] })
    expect(webOnly.targets).toEqual(['web'])
    expect(webOnly.options.native).toBe(false)

    const mobile = resolveApp({ ...baseProject, platforms: ['web', 'ios', 'android'] })
    expect(mobile.targets).toEqual(['web', 'android', 'ios'])
    expect(mobile.options.native).not.toBe(false)
    if (mobile.options.native) {
      expect(mobile.options.native.app.orientation).toBe('default')
      expect(mobile.options.native.app.ios).toEqual({ bundleId: baseProject.id })
      expect(mobile.options.native.app.android).toEqual({ applicationId: baseProject.id })
    }
  })

  test('passes JSON-widened string orientation through to native.app and rejects invalid values', () => {
    // JSON imports widen string fields (like `orientation`) to `string`; resolveApp must accept `string` and narrow it.
    const parsedPortrait: {
      name: string
      id: string
      scheme: string
      platforms: string[]
      orientation: string
    } = JSON.parse(
      JSON.stringify({
        ...baseProject,
        platforms: ['web', 'ios', 'android'],
        orientation: 'portrait',
      }),
    )
    const portrait = resolveApp(parsedPortrait)
    expect(portrait.options.native).not.toBe(false)
    if (portrait.options.native) {
      const narrowOrientation: 'default' | 'portrait' | 'landscape' | undefined =
        portrait.options.native.app.orientation
      expect(narrowOrientation).toBe('portrait')
    }

    const landscape = resolveApp({
      ...baseProject,
      platforms: ['web', 'ios'],
      orientation: 'landscape',
    })
    expect(landscape.options.native).not.toBe(false)
    if (landscape.options.native) {
      expect(landscape.options.native.app.orientation).toBe('landscape')
    }

    expect(() =>
      resolveApp({
        ...baseProject,
        platforms: ['web', 'ios'],
        orientation: 'upside-down',
      }),
    ).toThrow('disposabl.json: unsupported orientation')
  })

  test('supports per-platform IDs, version, and custom native module/plugin extras', () => {
    const prevMac = process.env.DISPOSABL_MACOS_BUILD
    try {
      process.env.DISPOSABL_MACOS_BUILD = '1'
      const resolved = resolveApp(
        {
          ...baseProject,
          androidId: 'com.acme.focus.android',
          macosId: 'com.acme.focus.mac',
          version: '2.3.0',
          platforms: ['web', 'android', 'ios', 'macos'],
        },
        {
          androidModules: {
            sources: ['native/PlayBilling.kt'],
            dependencies: ['com.android.billingclient:billing:9.1.0'],
          },
        },
      )
      expect(resolved.options.app.version).toBe('2.3.0')
      expect(resolved.options.native).not.toBe(false)
      if (resolved.options.native) {
        expect(resolved.options.native.app.ios).toEqual({ bundleId: 'com.acme.focus.mac' })
        expect(resolved.options.native.app.android).toEqual({ applicationId: 'com.acme.focus.android' })
        expect(resolved.options.native.androidModules).toEqual({
          sources: ['native/PlayBilling.kt'],
          dependencies: ['com.android.billingclient:billing:9.1.0'],
        })
      }
    } finally {
      if (prevMac === undefined) delete process.env.DISPOSABL_MACOS_BUILD
      else process.env.DISPOSABL_MACOS_BUILD = prevMac
    }
  })
})

describe('resolveFeatures & routes parity', () => {
  test('resolves platform IDs, version, paymentsEnabled, and extra account routes', () => {
    const f = resolveFeatures({
      ...baseProject,
      androidId: 'com.acme.android',
      macosId: 'com.acme.mac',
      version: '1.5.0',
      platforms: ['web', 'api'],
      features: ['payments'],
    })
    expect(f.paymentsEnabled).toBe(true)
    expect(f.billingEnabled).toBe(true)
    expect(f.authenticationEnabled).toBe(true)
    expect(f.androidApplicationId).toBe('com.acme.android')
    expect(f.macosBundleId).toBe('com.acme.mac')
    expect(f.appVersion).toBe('1.5.0')

    const accountPaths = getAccountPaths(f, [...emailFlowPaths, '/download'])
    expect(accountPaths).toContain('/validate-email')
    expect(accountPaths).toContain('/download')
    expect(getWebPaths(f, ['/download'])).toContain('/download')
  })
})

test('Play Billing is opt-in and can be disabled again in an existing app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'one-billing-'))
  const config = { ...import.meta, dir }
  const project = { ...baseProject, platforms: ['web', 'android'], features: ['payments'] }
  const adapter = () => readFileSync(join(dir, 'generated/store.android.ts'), 'utf8')
  try {
    expect(configurePayments(project, config).androidModules?.sources).toEqual(['generated/PlayBilling.kt'])
    expect(adapter()).toContain('createGoogleStore')
    expect(readFileSync(join(dir, 'generated/PlayBilling.kt'), 'utf8')).toContain('object PlayBilling')
    expect(configurePayments({ ...project, features: ['authentication'] }, config)).toEqual({})
    expect(adapter()).not.toContain('PlayBilling')
    expect(configurePayments({ ...project, platforms: ['web'] }, config)).toEqual({})
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
