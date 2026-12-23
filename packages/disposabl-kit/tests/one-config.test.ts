import { describe, expect, test } from 'bun:test'
import { resolveApp } from '../one'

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
})
