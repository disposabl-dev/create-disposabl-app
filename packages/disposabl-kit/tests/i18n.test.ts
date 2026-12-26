import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveFeatures } from '../features'
import {
  formatMessage,
  formatValidationError,
  getLocaleDirection,
  getRequiredPluralCategories,
  matchSupportedLocale,
  normalizeLocaleTag,
  parseRichSegments,
  resolveLocales,
  validateCatalogs,
} from '../i18n'
import { configureI18n, resolveApp } from '../one'
import { detectFrontendChanges, detectNativeChanges } from '../scripts/plan-release'
import { syncI18n } from '../scripts/i18n'

const ROOT = resolve(import.meta.dir, '../../..')
const BIN_PATH = resolve(import.meta.dir, '../bin.mjs')

const baseProject = {
  name: 'Atlas Notes',
  id: 'dev.disposabl.atlas',
  scheme: 'atlas',
  platforms: ['web', 'ios', 'android', 'macos'],
}

describe('BCP-47 locales, RTL detection, and store-locale matching', () => {
  test('normalizes canonical BCP-47 tags, legacy aliases, and rejects invalid/duplicate locales', () => {
    expect(resolveLocales(undefined)).toEqual(['en'])
    expect(resolveLocales(['en_us', 'iw', 'zh_hans', 'pt_br'])).toEqual([
      'en-US',
      'he',
      'zh-Hans',
      'pt-BR',
    ])
    expect(normalizeLocaleTag('in')).toBe('id')
    expect(() => resolveLocales([])).toThrow('disposabl.json: locales must be a non-empty array')
    expect(() => resolveLocales(['en', 'EN'])).toThrow('duplicate locale')
    expect(() => resolveLocales(['not_a_real_locale_tag_12345'])).toThrow('invalid BCP-47 locale')
    expect(() => resolveLocales(['english'])).toThrow('invalid BCP-47 locale')
    expect(() => resolveLocales(['../en'])).toThrow('invalid BCP-47 locale')
  })

  test('detects RTL across languages and scripts and matches App Store / Google Play tags', () => {
    for (const rtl of ['ar', 'ar-SA', 'he', 'iw', 'fa', 'ur', 'pa-Arab', 'ckb']) {
      expect(getLocaleDirection(rtl)).toBe('rtl')
    }
    for (const ltr of ['en', 'en-US', 'ja', 'zh-Hans', 'zh-Hant', 'es-419', 'pt-BR', 'pl']) {
      expect(getLocaleDirection(ltr)).toBe('ltr')
    }

    const supported = ['en', 'ar', 'he', 'zh-Hans', 'zh-Hant', 'es-419', 'pt-BR', 'ja']
    expect(matchSupportedLocale(['zh-CN'], supported, 'en')).toBe('zh-Hans')
    expect(matchSupportedLocale(['zh-TW'], supported, 'en')).toBe('zh-Hant')
    expect(matchSupportedLocale(['zh-HK'], supported, 'en')).toBe('zh-Hant')
    expect(matchSupportedLocale(['es-MX'], supported, 'en')).toBe('es-419')
    expect(matchSupportedLocale(['ar-EG'], supported, 'en')).toBe('ar')
    expect(matchSupportedLocale(['iw-IL'], supported, 'en')).toBe('he')
    expect(matchSupportedLocale(['fr-FR', 'ja-JP'], supported, 'en')).toBe('ja')
    expect(matchSupportedLocale(['ko-KR'], supported, 'en')).toBe('en')
  })
})

describe('plurals, interpolation, and rich tags', () => {
  test('formats English, Arabic (6 categories), exact =0 overrides, and placeholders', () => {
    const arPlurals = {
      zero: 'لا توجد رسائل',
      one: 'رسالة واحدة',
      two: 'رسالتان',
      few: '{{count}} رسائل',
      many: '{{count}} رسالة',
      other: '{{count}} رسالة',
    }
    expect(formatMessage('ar', arPlurals, { count: 0 })).toBe('لا توجد رسائل')
    expect(formatMessage('ar', arPlurals, { count: 1 })).toBe('رسالة واحدة')
    expect(formatMessage('ar', arPlurals, { count: 2 })).toBe('رسالتان')
    expect(formatMessage('ar', arPlurals, { count: 5 })).toBe('5 رسائل')
    expect(formatMessage('ar', arPlurals, { count: 15 })).toBe('15 رسالة')

    const enPlurals = {
      '=0': 'No files in {{folder}}',
      one: '1 file in {{folder}}',
      other: '{{count}} files in {{folder}}',
    }
    expect(formatMessage('en', enPlurals, { count: 0, folder: 'Inbox' })).toBe('No files in Inbox')
    expect(formatMessage('en', enPlurals, { count: 1, folder: 'Inbox' })).toBe('1 file in Inbox')
    expect(formatMessage('en', enPlurals, { count: 4, folder: 'Inbox' })).toBe('4 files in Inbox')
  })

  test('parses flat rich text tags safely and rejects malformed or nested tags', () => {
    const ok = parseRichSegments('Edit <code>Home.tsx</code> and read <link>docs</link>.')
    expect(ok.malformed).toBe(false)
    expect(ok.segments).toEqual([
      { type: 'text', text: 'Edit ' },
      { type: 'tag', name: 'code', text: 'Home.tsx' },
      { type: 'text', text: ' and read ' },
      { type: 'tag', name: 'link', text: 'docs' },
      { type: 'text', text: '.' },
    ])

    expect(parseRichSegments('Unclosed <code>Home.tsx').malformed).toBe(true)
    expect(parseRichSegments('Nested <a><b>bad</b></a>').malformed).toBe(true)
    expect(parseRichSegments('Mismatched <a>bad</b>').malformed).toBe(true)
  })
})

describe('fail-closed catalog validation', () => {
  const enCatalog = {
    'home.edit': 'Edit <code>Home.tsx</code> to start.',
    'files.attached': 'Attached {{count}} of {{max}}',
    'inbox.unread': {
      one: '{{count}} unread message',
      other: '{{count}} unread messages',
    },
  }

  test('reports missing locale file with structured translation queue and required plural forms', () => {
    const res = validateCatalogs({
      locales: ['en', 'ar'],
      catalogs: { en: enCatalog },
    })
    expect(res.ok).toBe(false)
    expect(res.issues.some((i) => i.code === 'missing_file' && i.locale === 'ar')).toBe(true)
    expect(res.requiredPluralCategories.ar).toEqual(getRequiredPluralCategories('ar'))
    expect(res.requiredPluralCategories.ar).toContain('few')
    expect(res.requiredPluralCategories.ar).toContain('many')
    expect(res.missingByLocale.ar).toHaveLength(3)
    expect(formatValidationError(res)).toContain('disposabl-kit i18n check --json')
  })

  test('catches missing keys, extra keys, placeholder/tag mismatches, and missing Arabic plural categories', () => {
    const brokenAr = {
      'home.edit': 'عدل Home.tsx للبدء.', // missing <code> tag
      'files.attached': 'تم إرفاق {{count}}', // missing {{max}}
      'inbox.unread': {
        one: 'رسالة واحدة',
        other: '{{count}} رسالة',
      }, // missing zero, two, few, many
      'stale.key': 'extra',
    }
    const res = validateCatalogs({
      locales: ['en', 'ar'],
      catalogs: { en: enCatalog, ar: brokenAr },
    })
    expect(res.ok).toBe(false)
    const codes = new Set(res.issues.map((i) => i.code))
    expect(codes.has('tag_mismatch')).toBe(true)
    expect(codes.has('placeholder_mismatch')).toBe(true)
    expect(codes.has('missing_plural_category')).toBe(true)
    expect(codes.has('extra_key')).toBe(true)
  })

  test('passes when every key, placeholder, rich tag, and required plural category matches', () => {
    const completeAr = {
      'home.edit': 'عدّل <code>Home.tsx</code> للبدء.',
      'files.attached': 'تم إرفاق {{count}} من {{max}}',
      'inbox.unread': {
        zero: 'لا توجد رسائل غير مقروءة',
        one: 'رسالة واحدة غير مقروءة',
        two: 'رسالتان غير مقروءتين',
        few: '{{count}} رسائل غير مقروءة',
        many: '{{count}} رسالة غير مقروءة',
        other: '{{count}} رسالة غير مقروءة',
      },
    }
    const res = validateCatalogs({
      locales: ['en', 'ar'],
      catalogs: { en: enCatalog, ar: completeAr },
    })
    expect(res.ok).toBe(true)
    expect(res.issues).toEqual([])
    expect(res.missingByLocale).toEqual({})
  })

  test('enforces per-form placeholder and rich-tag parity on regular plural forms while comparing =n overrides against source =n', () => {
    const pluralBase = {
      'folder.files': {
        '=0': 'No files',
        one: 'One file in <bdi>{{folder}}</bdi>',
        other: '{{count}} files in <bdi>{{folder}}</bdi>',
      },
    }

    // Dropping {{folder}} or <bdi> from only one regular plural form must fail even if present in `other`.
    const droppedInOne = validateCatalogs({
      locales: ['en', 'es'],
      catalogs: {
        en: pluralBase,
        es: {
          'folder.files': {
            '=0': 'Sin archivos',
            one: 'Un archivo',
            many: '{{count}} de archivos en <bdi>{{folder}}</bdi>',
            other: '{{count}} archivos en <bdi>{{folder}}</bdi>',
          },
        },
      },
    })
    expect(droppedInOne.ok).toBe(false)
    expect(droppedInOne.issues.some((i) => i.code === 'placeholder_mismatch')).toBe(true)
    expect(droppedInOne.issues.some((i) => i.code === 'tag_mismatch')).toBe(true)

    // Faithful `=0` override omitting {{folder}}/<bdi> (matching source `=0`) passes while regular forms keep them.
    // Note: CLDR Spanish (`es`) requires `one`, `many`, and `other`.
    const validEs = validateCatalogs({
      locales: ['en', 'es'],
      catalogs: {
        en: pluralBase,
        es: {
          'folder.files': {
            '=0': 'Sin archivos',
            one: 'Un archivo en <bdi>{{folder}}</bdi>',
            many: '{{count}} de archivos en <bdi>{{folder}}</bdi>',
            other: '{{count}} archivos en <bdi>{{folder}}</bdi>',
          },
        },
      },
    })
    expect(validEs.ok).toBe(true)
  })
})

describe('syncI18n, configureI18n, resolveApp, CLI, and release planning', () => {
  test('emits typed generated/i18n.ts (default locale only inline), hashed public/locales, and excludes locales from native.public', () => {
    const dir = mkdtempSync(join(tmpdir(), 'disposabl-i18n-'))
    const appDir = join(dir, 'apps/app')
    mkdirSync(join(appDir, 'locales'), { recursive: true })
    mkdirSync(join(appDir, 'public/images'), { recursive: true })
    writeFileSync(join(appDir, 'public/app-icon.png'), 'png')
    writeFileSync(join(appDir, 'public/images/hero.png'), 'png')

    const en = {
      'home.greeting': 'Hello {{name}}',
      'home.edit': 'Edit <code>Home.tsx</code>',
      'items.count': { one: '{{count}} item', other: '{{count}} items' },
    }
    const ar = {
      'home.greeting': 'مرحبا {{name}}',
      'home.edit': 'عدّل <code>Home.tsx</code>',
      'items.count': {
        zero: 'لا عناصر',
        one: 'عنصر واحد',
        two: 'عنصران',
        few: '{{count}} عناصر',
        many: '{{count}} عنصرًا',
        other: '{{count}} عنصر',
      },
    }
    writeFileSync(join(appDir, 'locales/en.json'), JSON.stringify(en, null, 2))

    try {
      // Missing Arabic locale fails closed immediately (as in `one check`).
      expect(() => syncI18n({ locales: ['en', 'ar'] }, appDir)).toThrow('Missing locale file')

      // CLI `--json` exits 1 with structured missing-translation queue.
      writeFileSync(
        join(dir, 'disposabl.json'),
        JSON.stringify({ ...baseProject, locales: ['en', 'ar'] }, null, 2),
      )
      let cliFailed = false
      try {
        execFileSync('node', [BIN_PATH, 'i18n', 'check', '--json', '--app', appDir, '--project', join(dir, 'disposabl.json')], {
          encoding: 'utf8',
          stdio: 'pipe',
        })
      } catch (err) {
        cliFailed = true
        const stdout = (err as { stdout?: string }).stdout ?? ''
        const parsed = JSON.parse(stdout) as { ok: boolean; missingByLocale: { ar: unknown[] } }
        expect(parsed.ok).toBe(false)
        expect(parsed.missingByLocale.ar).toHaveLength(3)
      }
      expect(cliFailed).toBe(true)

      // Add complete Arabic translation -> sync succeeds.
      writeFileSync(join(appDir, 'locales/ar.json'), JSON.stringify(ar, null, 2))
      const synced = syncI18n({ locales: ['en', 'ar'] }, appDir)
      expect(synced.validation.ok).toBe(true)
      expect(synced.manifest.en.dir).toBe('ltr')
      expect(synced.manifest.ar.dir).toBe('rtl')
      expect(synced.manifest.ar.path).toMatch(/^\/locales\/ar\.[a-f0-9]{8}\.json$/)

      // native.public includes app-icon.png + images/**, NEVER locales/**!
      expect(synced.nativePublic).toEqual(['app-icon.png', 'images/**'])

      // generated/i18n.ts embeds ONLY default (en) messages, NOT Arabic strings.
      const generated = readFileSync(synced.generatedFile, 'utf8')
      expect(generated).toContain('export type AppLocale = "en" | "ar"')
      expect(generated).toContain('"home.greeting": { "name": string | number }')
      expect(generated).toContain('"items.count": { "count": number }')
      expect(generated).toContain('"home.edit": "code"')
      expect(generated).toContain('Hello {{name}}')
      expect(generated).not.toContain('مرحبا {{name}}')

      // Hashed public files exist and stale hashes get pruned on translation update.
      const publicBefore = readdirSync(join(appDir, 'public/locales')).sort()
      expect(publicBefore).toHaveLength(2)

      writeFileSync(
        join(appDir, 'locales/ar.json'),
        JSON.stringify({ ...ar, 'home.greeting': 'أهلاً {{name}}' }, null, 2),
      )
      const resynced = syncI18n({ locales: ['en', 'ar'] }, appDir)
      expect(resynced.manifest.ar.hash).not.toBe(synced.manifest.ar.hash)
      const publicAfter = readdirSync(join(appDir, 'public/locales')).sort()
      expect(publicAfter).toHaveLength(2)
      expect(publicAfter).toContain(`ar.${resynced.manifest.ar.hash}.json`)
      expect(publicAfter).not.toContain(`ar.${synced.manifest.ar.hash}.json`)

      // resolveApp + configureI18n infer CFBundleLocalizations, CFBundleDevelopmentRegion, and native.public.
      const extras = configureI18n({ ...baseProject, locales: ['en', 'ar'] }, { ...import.meta, dir: appDir })
      const appConfig = resolveApp({ ...baseProject, locales: ['en', 'ar'] }, extras)
      expect(appConfig.options.native).not.toBe(false)
      if (appConfig.options.native) {
        expect(appConfig.options.native.public).toEqual(['app-icon.png', 'images/**'])
        expect(appConfig.options.native.app.ios).toEqual({
          bundleId: baseProject.id,
          infoPlist: { CFBundleLocalizations: ['en', 'ar'] },
        })
      }

      // Non-English default locale sets CFBundleDevelopmentRegion on Apple targets.
      const arabicFirst = resolveApp({ ...baseProject, locales: ['ar', 'en'] })
      if (arabicFirst.options.native) {
        expect(arabicFirst.options.native.app.ios).toEqual({
          bundleId: baseProject.id,
          infoPlist: {
            CFBundleLocalizations: ['ar', 'en'],
            CFBundleDevelopmentRegion: 'ar',
          },
        })
      }

      // resolveFeatures exposes locales, defaultLocale, and hasRtlLocale.
      const resolvedFeatures = resolveFeatures({ ...baseProject, locales: ['en', 'ar'] })
      expect(resolvedFeatures.locales).toEqual(['en', 'ar'])
      expect(resolvedFeatures.defaultLocale).toBe('en')
      expect(resolvedFeatures.hasRtlLocale).toBe(true)

      // CLI exits 0 when complete.
      const okStdout = execFileSync(
        'node',
        [BIN_PATH, 'i18n', 'check', '--json', '--app', appDir, '--project', join(dir, 'disposabl.json')],
        { encoding: 'utf8' },
      )
      expect(JSON.parse(okStdout).ok).toBe(true)

      // CLI `--json` returns clean JSON `{ ok: false, error }` on invalid `disposabl.json` locales (never a stack trace).
      const invalidManifest = join(dir, 'invalid-disposabl.json')
      writeFileSync(
        invalidManifest,
        JSON.stringify({ ...baseProject, locales: ['en', 'EN'] }, null, 2),
      )
      for (const sub of ['check', 'build'] as const) {
        let exitedNonZero = false
        try {
          execFileSync(
            'node',
            [BIN_PATH, 'i18n', sub, '--json', '--app', appDir, '--project', invalidManifest],
            { encoding: 'utf8', stdio: 'pipe' },
          )
        } catch (err) {
          exitedNonZero = true
          const stdout = (err as { stdout?: string }).stdout ?? ''
          const parsed = JSON.parse(stdout) as { ok: boolean; error?: string }
          expect(parsed.ok).toBe(false)
          expect(parsed.error).toContain('duplicate locale')
        }
        expect(exitedNonZero).toBe(true)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('triggers Apple native rebuild and all-platform frontend releases when disposabl.json locales or kit i18n.ts change', () => {
    const baseManifest = JSON.stringify({ ...baseProject, locales: ['en'] })
    const headProject = { ...baseProject, locales: ['en', 'ar'] }

    expect(
      detectNativeChanges({
        platform: 'ios',
        changedFiles: ['disposabl.json'],
        baseManifestText: baseManifest,
        headProject,
      }),
    ).toEqual(['disposabl.json (locales)'])

    expect(
      detectNativeChanges({
        platform: 'macos',
        changedFiles: ['disposabl.json'],
        baseManifestText: baseManifest,
        headProject,
      }),
    ).toEqual(['disposabl.json (locales)'])

    expect(
      detectNativeChanges({
        platform: 'android',
        changedFiles: ['disposabl.json'],
        baseManifestText: baseManifest,
        headProject,
      }),
    ).toEqual([])

    // Reordering locales changes the bundled default language -> must trigger Android/iOS/macOS frontend updates.
    expect(
      detectFrontendChanges({
        platform: 'android',
        changedFiles: ['disposabl.json'],
        baseManifestText: JSON.stringify({ ...baseProject, locales: ['en', 'ar'] }),
        headProject: { ...baseProject, locales: ['ar', 'en'] },
      }),
    ).toEqual(['disposabl.json'])

    // Editing packages/disposabl-kit/i18n.ts must trigger frontend updates on every native platform.
    expect(
      detectFrontendChanges({
        platform: 'android',
        changedFiles: ['packages/disposabl-kit/i18n.ts'],
        baseManifestText: baseManifest,
        headProject: { ...baseProject, locales: ['en'] },
      }),
    ).toEqual(['packages/disposabl-kit/i18n.ts'])

    expect(
      detectNativeChanges({
        platform: 'ios',
        changedFiles: ['apps/app/public/locales/ar.12345678.json'],
        baseManifestText: baseManifest,
        headProject: { ...baseProject, locales: ['en'] },
      }),
    ).toEqual([])
  })

  test('MCP shim exports One.Storage, useLocales, and getURL; I18nProvider handles storage, RTL deferral, fallback plurals, offline retry, and safe tRich', () => {
    const shimSrc = readFileSync(
      resolve(ROOT, 'packages/disposabl-kit/client/one-mcp-shim.web.tsx'),
      'utf8',
    )
    expect(shimSrc).toContain('export function useLocales')
    expect(shimSrc).toContain('export function getURL')
    expect(shimSrc).toContain('getItem(key: string)')
    expect(shimSrc).toContain('setItem(key: string, value: string)')
    expect(shimSrc).toContain('removeItem(key: string)')

    // Run real I18nProvider + createTypedI18n behavior in an isolated Bun process to avoid
    // global `mock.module('one')` collisions with sibling test suites.
    const script = `
      import { mock } from 'bun:test'
      import React from 'react'
      import * as jsxRuntime from 'react/jsx-runtime'
      import * as jsxDevRuntime from 'react/jsx-dev-runtime'
      import { renderToStaticMarkup } from 'react-dom/server'

      mock.module('one/jsx-runtime', () => jsxRuntime)
      mock.module('one/jsx-dev-runtime', () => jsxDevRuntime)

      const store = new Map()
      const storageOps = []
      const docAttrs = {}
      const appListeners = []
      const netListeners = []
      let deviceTags = [{ languageTag: 'ar-SA', textDirection: 'rtl' }]

      globalThis.document = {
        documentElement: {
          setAttribute(k, v) { docAttrs[k] = v },
        },
      }

      let fetchAttempt = 0
      const arMessages = {
        'files.count': {
          zero: 'لا ملفات',
          one: 'ملف واحد',
          two: 'ملفان',
          few: '{{count}} ملفات',
          many: '{{count}} ملفًا',
          other: '{{count}} ملف',
        },
        'home.edit': 'عدّل <code>{{file}}</code> الآن.',
      }
      const jaMessages = {
        'files.count': { other: '{{count}} 件のファイル' },
        'home.edit': '<code>{{file}}</code> を編集します。',
      }

      globalThis.fetch = async (url) => {
        fetchAttempt++
        if (fetchAttempt === 1) throw new Error('offline')
        if (String(url).includes('/locales/ar.')) {
          return new Response(JSON.stringify(arMessages), { status: 200 })
        }
        return new Response(JSON.stringify(jaMessages), { status: 200 })
      }

      mock.module('one', () => ({
        One: {
          platform: 'ios',
          Storage: {
            getItem(k) { storageOps.push(['get', k]); return store.get(k) ?? null },
            setItem(k, v) { storageOps.push(['set', k]); store.set(k, v) },
            removeItem(k) { storageOps.push(['remove', k]); store.delete(k) },
          },
          AppState: {
            subscribe(fn) { appListeners.push(fn); return () => {} },
          },
          Network: {
            addStateListener(fn) { netListeners.push(fn); return { remove: () => {} } },
          },
        },
        getURL: () => 'https://app.example.test',
        useLocales: () => deviceTags,
      }))

      const { createTypedI18n } = await import(${JSON.stringify(resolve(ROOT, 'packages/disposabl-kit/client/i18n/index.tsx'))})

      const config = {
        defaultLocale: 'en',
        locales: ['en', 'ar', 'ja'],
        defaultMessages: {
          'files.count': { one: '{{count}} file', other: '{{count}} files' },
          'home.edit': 'Edit <code>{{file}}</code> now.',
        },
        manifest: {
          en: { locale: 'en', hash: 'h-en', dir: 'ltr', path: '/locales/en.h-en.json', nativeName: 'English' },
          ar: { locale: 'ar', hash: 'h-ar', dir: 'rtl', path: '/locales/ar.h-ar.json', nativeName: 'العربية' },
          ja: { locale: 'ja', hash: 'h-ja', dir: 'ltr', path: '/locales/ja.h-ja.json', nativeName: '日本語' },
        },
      }

      const typed = createTypedI18n(config)

      // 1. Standalone fallback (MCP App without <I18nProvider>) + tRich safe param isolation.
      function StandaloneProbe() {
        const i18n = typed.useI18n()
        const rich = i18n.tRich(
          'home.edit',
          { code: (text) => React.createElement('code', null, text) },
          { file: '</code><bad>x' },
        )
        return React.createElement('div', { 'data-locale': i18n.locale, 'data-dir': i18n.dir },
          i18n.t('files.count', { count: 1 }), '|', rich)
      }
      const standaloneHtml = renderToStaticMarkup(React.createElement(StandaloneProbe))
      if (!standaloneHtml.includes('1 file|Edit <code>&lt;/code&gt;&lt;bad&gt;x</code> now.')) {
        throw new Error('Unexpected standalone/tRich output: ' + standaloneHtml)
      }

      // 2. While Japanese catalog is not cached yet, fallback MUST use English plural rules ("1 file", NOT "1 files")
      //    and RTL locale MUST NOT flip dir to rtl before catalog loads!
      deviceTags = [{ languageTag: 'ja-JP', textDirection: 'ltr' }]
      function ProviderProbe() {
        const i18n = typed.useI18n()
        return React.createElement('span', {
          'data-locale': i18n.locale,
          'data-dir': i18n.dir,
          'data-ready': String(i18n.ready),
        }, i18n.t('files.count', { count: 1 }))
      }
      const jaFallbackHtml = renderToStaticMarkup(
        React.createElement(typed.I18nProvider, null, React.createElement(ProviderProbe)),
      )
      if (!jaFallbackHtml.includes('data-locale="en"') || !jaFallbackHtml.includes('>1 file<')) {
        throw new Error('Japanese fallback used wrong plural rules: ' + jaFallbackHtml)
      }

      // 3. Uncached Arabic stays dir="ltr" on frame 1 (no mirrored English!), whereas cached Arabic uses One.Storage.getItem
      //    and renders Arabic RTL synchronously on frame 1!
      deviceTags = [{ languageTag: 'ar-SA', textDirection: 'rtl' }]
      const uncachedArHtml = renderToStaticMarkup(
        React.createElement(typed.I18nProvider, null, React.createElement(ProviderProbe)),
      )
      if (!uncachedArHtml.includes('data-dir="ltr"') || !uncachedArHtml.includes('data-ready="false"')) {
        throw new Error('Uncached Arabic flipped dir prematurely: ' + uncachedArHtml)
      }
      if (!storageOps.some(([op]) => op === 'get')) {
        throw new Error('Expected One.Storage.getItem to be called')
      }

      // Seed single-slot cache for Arabic and verify synchronous cache hit + RTL!
      store.set('disposabl:i18n:cache', JSON.stringify({ locale: 'ar', hash: 'h-ar', messages: arMessages }))
      const cachedArHtml = renderToStaticMarkup(
        React.createElement(typed.I18nProvider, null, React.createElement(ProviderProbe)),
      )
      if (!cachedArHtml.includes('data-locale="ar"') || !cachedArHtml.includes('data-dir="rtl"') || !cachedArHtml.includes('data-ready="true"') || !cachedArHtml.includes('ملف واحد')) {
        throw new Error('Cached Arabic did not render synchronously in RTL: ' + cachedArHtml)
      }

      // Verify persisted language setting via One.Storage.getItem overrides device locale.
      store.set('disposabl:i18n:setting', 'ja')
      store.set('disposabl:i18n:cache', JSON.stringify({ locale: 'ja', hash: 'h-ja', messages: jaMessages }))
      const persistedJaHtml = renderToStaticMarkup(
        React.createElement(typed.I18nProvider, null, React.createElement(ProviderProbe)),
      )
      if (!persistedJaHtml.includes('data-locale="ja"') || !persistedJaHtml.includes('1 件のファイル')) {
        throw new Error('Persisted Japanese override failed: ' + persistedJaHtml)
      }

      console.log('I18N_CLIENT_RUNTIME_OK')
    `
    const output = execFileSync('bun', ['-e', script], {
      cwd: resolve(ROOT, 'apps/app'),
      encoding: 'utf8',
    })
    expect(output).toContain('I18N_CLIENT_RUNTIME_OK')
  })

  test('starter repo ships valid default English catalog, RTL custom variant, and i18n documentation', () => {
    const manifest = JSON.parse(readFileSync(resolve(ROOT, 'disposabl.json'), 'utf8')) as {
      locales?: string[]
    }
    expect(manifest.locales).toEqual(['en'])
    expect(existsSync(resolve(ROOT, 'apps/app/locales/en.json'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'packages/disposabl-kit/docs/i18n.md'))).toBe(true)

    const globals = readFileSync(resolve(ROOT, 'apps/app/styles/globals.css'), 'utf8')
    expect(globals).toContain("@custom-variant rtl (&:where([dir='rtl'], [dir='rtl'] *));")

    const okStdout = execFileSync('node', [BIN_PATH, 'i18n', 'check', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    const parsed = JSON.parse(okStdout) as { ok: boolean; defaultLocale: string; baseKeyCount: number }
    expect(parsed.ok).toBe(true)
    expect(parsed.defaultLocale).toBe('en')
    expect(parsed.baseKeyCount).toBeGreaterThan(20)
  })
})
