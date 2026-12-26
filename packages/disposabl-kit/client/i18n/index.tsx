import { getURL, One, useLocales } from 'one'
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  formatMessage,
  getLocaleDirection,
  interpolateText,
  matchSupportedLocale,
  parseRichSegments,
  selectMessageTemplate,
  type I18nConfig,
  type LocaleManifestEntry,
  type MessageCatalog,
  type TextDirection,
} from '../../i18n'

const SETTING_STORAGE_KEY = 'disposabl:i18n:setting'
const CACHE_STORAGE_KEY = 'disposabl:i18n:cache'

export type LocaleSetting<TLocale extends string = string> = 'system' | TLocale

type CachedLocalePayload = {
  locale: string
  hash: string
  messages: MessageCatalog
}

export type RichTagRenderer = (text: string) => ReactNode

export type I18nContextValue<
  TLocale extends string = string,
  TKey extends string = string,
  TParams extends Record<TKey, Record<string, string | number> | undefined> = Record<
    TKey,
    Record<string, string | number> | undefined
  >,
  TRichTags extends Partial<Record<TKey, string>> = Partial<Record<TKey, string>>,
> = {
  locale: TLocale
  setting: LocaleSetting<TLocale>
  dir: TextDirection
  isRtl: boolean
  locales: readonly TLocale[]
  manifest: Readonly<Record<TLocale, LocaleManifestEntry>>
  ready: boolean
  setLocale: (next: LocaleSetting<TLocale>) => void
  retry: () => void
  t: <K extends TKey>(
    key: K,
    ...args: TParams[K] extends undefined ? [params?: undefined] : [params: TParams[K]]
  ) => string
  tRich: <K extends keyof TRichTags & TKey>(
    key: K,
    tags: Record<NonNullable<TRichTags[K]>, RichTagRenderer>,
    ...args: TParams[K] extends undefined ? [params?: undefined] : [params: TParams[K]]
  ) => ReactNode
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string
  formatCurrency: (
    value: number,
    currency: string,
    options?: Omit<Intl.NumberFormatOptions, 'style' | 'currency'>,
  ) => string
  formatDate: (value: Date | number, options?: Intl.DateTimeFormatOptions) => string
  formatRelativeTime: (
    value: number,
    unit: Intl.RelativeTimeFormatUnit,
    options?: Intl.RelativeTimeFormatOptions,
  ) => string
  formatList: (values: readonly string[], options?: Intl.ListFormatOptions) => string
}

function readStorage(key: string): string | null {
  try {
    if (One.platform === 'web') {
      return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null
    }
    return One.Storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (One.platform === 'web') {
      if (typeof window !== 'undefined') window.localStorage.setItem(key, value)
      return
    }
    One.Storage?.setItem(key, value)
  } catch {
    // Ignore storage quota / privacy mode errors cleanly.
  }
}

function removeStorage(key: string): void {
  try {
    if (One.platform === 'web') {
      if (typeof window !== 'undefined') window.localStorage.removeItem(key)
      return
    }
    One.Storage?.removeItem(key)
  } catch {
    // Ignore storage errors cleanly.
  }
}

function readCachedLocale(locale: string, hash: string): MessageCatalog | null {
  const raw = readStorage(CACHE_STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<CachedLocalePayload>
    if (
      parsed.locale === locale &&
      parsed.hash === hash &&
      parsed.messages &&
      typeof parsed.messages === 'object' &&
      !Array.isArray(parsed.messages)
    ) {
      return parsed.messages as MessageCatalog
    }
  } catch {
    // Ignore corrupt cache entries and refetch.
  }
  return null
}

function writeCachedLocale(payload: CachedLocalePayload): void {
  // Single-slot cache: keeps only the user's active locale on disk even when the app supports 50+ locales.
  writeStorage(CACHE_STORAGE_KEY, JSON.stringify(payload))
}

function resolveLocaleAssetOrigin(explicitSite?: string): string {
  if (One.platform === 'web') return ''
  if (explicitSite) return explicitSite.replace(/\/+$/, '')

  const devUrl = (() => {
    try {
      const url = getURL()
      return url && url !== 'http://one-server.example.com' ? url.replace(/\/+$/, '') : ''
    } catch {
      return ''
    }
  })()

  if (process.env.NODE_ENV !== 'production' && devUrl) {
    return devUrl
  }

  const convexUrl = process.env.VITE_CONVEX_URL?.trim()
  if (convexUrl) {
    try {
      const parsed = new URL(convexUrl)
      if (parsed.hostname.endsWith('.convex.cloud')) {
        parsed.hostname = parsed.hostname.replace(/\.convex\.cloud$/, '.convex.site')
        return parsed.origin
      }
      return parsed.origin
    } catch {
      // Fall through to getURL().
    }
  }

  return devUrl
}

function readWebQueryLocale(supported: readonly string[]): string | null {
  if (One.platform !== 'web' || typeof window === 'undefined') return null
  try {
    const param = new URLSearchParams(window.location.search).get('locale')?.trim()
    if (!param) return null
    const matched = matchSupportedLocale([param], supported, '')
    return matched || null
  } catch {
    return null
  }
}

function applyDocumentDirection(locale: string, dir: TextDirection): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  try {
    document.documentElement.setAttribute('lang', locale)
    // Always sync `dir` explicitly with the effective loaded locale so Web + Native pages
    // (and iOS <Tabs>, <Stack>, back swipe, and sheets) match the active rendered language.
    document.documentElement.setAttribute('dir', dir)
  } catch {
    // Ignore on non-DOM hosts.
  }
}

function renderRichMessage(
  locale: string,
  entry: MessageCatalog[string],
  tags: Record<string, RichTagRenderer>,
  params?: Record<string, string | number>,
): ReactNode {
  // Parse catalog markup BEFORE interpolating runtime params so user-controlled values
  // cannot inject tags or break balanced catalog markup.
  const rawTemplate = selectMessageTemplate(locale, entry, params)
  const { segments } = parseRichSegments(rawTemplate)
  return segments.map((segment, index) => {
    const text = interpolateText(segment.text, params)
    if (segment.type === 'text') {
      return <Fragment key={index}>{text}</Fragment>
    }
    const render = tags[segment.name]
    return <Fragment key={index}>{render ? render(text) : text}</Fragment>
  })
}

function createStaticFallbackContext<
  TDefaultLocale extends string,
  TLocale extends string,
  TMessages extends MessageCatalog,
  TParams extends Record<
    Extract<keyof TMessages, string>,
    Record<string, string | number> | undefined
  >,
  TRichTags extends Partial<Record<Extract<keyof TMessages, string>, string>>,
>(
  config: I18nConfig<TDefaultLocale, TLocale, TMessages, TParams, TRichTags>,
): I18nContextValue<TLocale, Extract<keyof TMessages, string>, TParams, TRichTags> {
  const defaultLocale = config.defaultLocale as unknown as TLocale
  const dir = config.manifest[defaultLocale]?.dir ?? getLocaleDirection(defaultLocale)
  const t = (key: string, params?: Record<string, string | number>): string => {
    const entry = config.defaultMessages[key]
    return entry ? formatMessage(config.defaultLocale, entry, params) : key
  }
  const tRich = (
    key: string,
    tags: Record<string, RichTagRenderer>,
    params?: Record<string, string | number>,
  ): ReactNode => {
    const entry = config.defaultMessages[key]
    return entry ? renderRichMessage(config.defaultLocale, entry, tags, params) : key
  }

  return {
    locale: defaultLocale,
    setting: 'system',
    dir,
    isRtl: dir === 'rtl',
    locales: config.locales,
    manifest: config.manifest,
    ready: true,
    setLocale: () => {},
    retry: () => {},
    t: t as I18nContextValue<TLocale, Extract<keyof TMessages, string>, TParams, TRichTags>['t'],
    tRich: tRich as I18nContextValue<
      TLocale,
      Extract<keyof TMessages, string>,
      TParams,
      TRichTags
    >['tRich'],
    formatNumber: (value, options) => new Intl.NumberFormat(defaultLocale, options).format(value),
    formatCurrency: (value, currency, options) =>
      new Intl.NumberFormat(defaultLocale, { ...options, style: 'currency', currency }).format(
        value,
      ),
    formatDate: (value, options) => new Intl.DateTimeFormat(defaultLocale, options).format(value),
    formatRelativeTime: (value, unit, options) =>
      new Intl.RelativeTimeFormat(defaultLocale, options).format(value, unit),
    formatList: (values, options) => new Intl.ListFormat(defaultLocale, options).format(values),
  }
}

const I18nContext = createContext<I18nContextValue | null>(null)

export type I18nProviderProps<
  TDefaultLocale extends string = string,
  TLocale extends string = string,
  TMessages extends MessageCatalog = MessageCatalog,
  TParams extends Record<string, Record<string, string | number> | undefined> = Record<
    Extract<keyof TMessages, string>,
    Record<string, string | number> | undefined
  >,
  TRichTags extends Partial<Record<string, string>> = Partial<
    Record<Extract<keyof TMessages, string>, string>
  >,
> = {
  config: I18nConfig<TDefaultLocale, TLocale, TMessages, TParams, TRichTags>
  site?: string
  children: ReactNode
}

export function I18nProvider<
  TDefaultLocale extends string,
  TLocale extends string,
  TMessages extends MessageCatalog,
  TParams extends Record<string, Record<string, string | number> | undefined> = Record<
    Extract<keyof TMessages, string>,
    Record<string, string | number> | undefined
  >,
  TRichTags extends Partial<Record<string, string>> = Partial<
    Record<Extract<keyof TMessages, string>, string>
  >,
>({ config, site, children }: I18nProviderProps<TDefaultLocale, TLocale, TMessages, TParams, TRichTags>) {
  const deviceLocales = useLocales()
  const [hydrated, setHydrated] = useState(One.platform !== 'web')
  const [retryCount, setRetryCount] = useState(0)
  const failedKeyRef = useRef<string | null>(null)
  const [setting, setSettingState] = useState<LocaleSetting<TLocale>>(() => {
    if (One.platform === 'web') return 'system'
    const stored = readStorage(SETTING_STORAGE_KEY)
    if (stored && stored !== 'system' && config.locales.includes(stored as TLocale)) {
      return stored as TLocale
    }
    return 'system'
  })

  // Hydrate persisted or `?locale=` preference after mount on web to avoid SSG hydration mismatch.
  useEffect(() => {
    if (One.platform !== 'web') return
    setHydrated(true)
    const queryLocale = readWebQueryLocale(config.locales)
    if (queryLocale) {
      setSettingState(queryLocale as TLocale)
      return
    }
    const stored = readStorage(SETTING_STORAGE_KEY)
    if (stored && stored !== 'system' && config.locales.includes(stored as TLocale)) {
      setSettingState(stored as TLocale)
    }
  }, [config.locales])

  const resolvedLocale = useMemo<TLocale>(() => {
    if (One.platform === 'web' && !hydrated) {
      return config.defaultLocale as unknown as TLocale
    }
    if (setting !== 'system' && config.locales.includes(setting)) {
      return setting
    }
    const candidates = deviceLocales.map((item) => item.languageTag).filter(Boolean)
    return matchSupportedLocale(candidates, config.locales, config.defaultLocale) as TLocale
  }, [config.defaultLocale, config.locales, deviceLocales, hydrated, setting])

  const manifestEntry = config.manifest[resolvedLocale]

  const [loaded, setLoaded] = useState<{
    locale: string
    hash: string
    messages: MessageCatalog
  }>(() => {
    if (resolvedLocale === config.defaultLocale) {
      return {
        locale: config.defaultLocale,
        hash: config.manifest[config.defaultLocale as unknown as TLocale]?.hash ?? '',
        messages: config.defaultMessages,
      }
    }
    const hash = manifestEntry?.hash ?? ''
    const cached = One.platform !== 'web' && hash ? readCachedLocale(resolvedLocale, hash) : null
    if (cached) {
      return { locale: resolvedLocale, hash, messages: cached }
    }
    return {
      locale: config.defaultLocale,
      hash: config.manifest[config.defaultLocale as unknown as TLocale]?.hash ?? '',
      messages: config.defaultMessages,
    }
  })

  const ready = resolvedLocale === config.defaultLocale || loaded.locale === resolvedLocale
  // Keep rendered locale, plural rules, and document `dir`/`lang` synchronized with the
  // catalog actually displayed so English fallback never mirrors in RTL while a locale loads.
  const effectiveLocale = (ready ? resolvedLocale : config.defaultLocale) as TLocale
  const effectiveEntry = config.manifest[effectiveLocale]
  const dir: TextDirection = effectiveEntry?.dir ?? getLocaleDirection(effectiveLocale)

  useEffect(() => {
    applyDocumentDirection(effectiveLocale, dir)
  }, [effectiveLocale, dir])

  const targetCacheKey = manifestEntry ? `${resolvedLocale}:${manifestEntry.hash}` : null
  const targetCacheKeyRef = useRef<string | null>(targetCacheKey)
  targetCacheKeyRef.current = targetCacheKey

  useEffect(() => {
    if (resolvedLocale === config.defaultLocale) {
      failedKeyRef.current = null
      setLoaded({
        locale: config.defaultLocale,
        hash: config.manifest[config.defaultLocale as unknown as TLocale]?.hash ?? '',
        messages: config.defaultMessages,
      })
      return
    }

    const entry = config.manifest[resolvedLocale]
    if (!entry) return
    const key = `${resolvedLocale}:${entry.hash}`

    // 1. Check single-slot local cache first (instant offline hit).
    const cached = readCachedLocale(resolvedLocale, entry.hash)
    if (cached) {
      failedKeyRef.current = null
      setLoaded({ locale: resolvedLocale, hash: entry.hash, messages: cached })
      return
    }

    // 2. Cache miss: fetch ONLY this user's 1 content-hashed locale JSON from CDN/origin.
    const origin = resolveLocaleAssetOrigin(site)
    if (One.platform !== 'web' && !origin) {
      failedKeyRef.current = null
      return
    }

    failedKeyRef.current = null
    let cancelled = false
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
    const url = `${origin}${entry.path}`

    void fetch(url, { signal: controller?.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data: unknown = await response.json()
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('Invalid locale payload')
        }
        if (cancelled) return
        const messages = data as MessageCatalog
        writeCachedLocale({ locale: resolvedLocale, hash: entry.hash, messages })
        failedKeyRef.current = null
        setLoaded({ locale: resolvedLocale, hash: entry.hash, messages })
      })
      .catch(() => {
        if (cancelled) return
        // Offline or transient error: stay gracefully on bundled defaultMessages until reconnect/foreground/retry.
        failedKeyRef.current = key
      })

    return () => {
      cancelled = true
      controller?.abort()
    }
  }, [config.defaultLocale, config.defaultMessages, config.manifest, resolvedLocale, retryCount, site])

  const retry = useCallback(() => {
    failedKeyRef.current = null
    setRetryCount((n) => n + 1)
  }, [])

  // Keep reconnect/foreground listeners mounted stably across retries (keyed only on `ready`),
  // triggering only after a real fetch failure AND on a genuine offline->online or background->active
  // transition so One.Network's initial snapshot never aborts or loops an in-flight download.
  useEffect(() => {
    if (ready) return
    const cleanups: Array<() => void> = []

    const triggerRetryIfFailed = () => {
      const currentTarget = targetCacheKeyRef.current
      if (!currentTarget || failedKeyRef.current !== currentTarget) return
      failedKeyRef.current = null
      setRetryCount((n) => n + 1)
    }

    if (One.platform === 'web') {
      if (typeof window !== 'undefined') {
        window.addEventListener('online', triggerRetryIfFailed)
        cleanups.push(() => window.removeEventListener('online', triggerRetryIfFailed))
      }
      if (typeof document !== 'undefined') {
        const onVisible = () => {
          if (document.visibilityState === 'visible') triggerRetryIfFailed()
        }
        document.addEventListener('visibilitychange', onVisible)
        cleanups.push(() => document.removeEventListener('visibilitychange', onVisible))
      }
    } else {
      let wasInactive = false
      try {
        const unsubApp = One.AppState?.subscribe((state) => {
          if (state === 'active') {
            if (wasInactive) triggerRetryIfFailed()
            wasInactive = false
          } else {
            wasInactive = true
          }
        })
        if (typeof unsubApp === 'function') cleanups.push(unsubApp)
      } catch {
        // Ignore hosts without AppState subscription support.
      }

      let wasConnected: boolean | null = null
      try {
        const subNet = One.Network?.addStateListener((state) => {
          const connected = Boolean(state?.isConnected)
          if (wasConnected === false && connected) {
            triggerRetryIfFailed()
          }
          wasConnected = connected
        })
        if (subNet && typeof subNet.remove === 'function') {
          cleanups.push(() => subNet.remove())
        }
      } catch {
        // Ignore hosts without Network listener support.
      }
    }

    return () => {
      for (const fn of cleanups) fn()
    }
  }, [ready])

  const setLocale = useCallback(
    (next: LocaleSetting<TLocale>) => {
      if (next === 'system') {
        removeStorage(SETTING_STORAGE_KEY)
        setSettingState('system')
        if (!ready) {
          failedKeyRef.current = null
          setRetryCount((n) => n + 1)
        }
        return
      }
      if (!config.locales.includes(next)) return
      writeStorage(SETTING_STORAGE_KEY, next)
      setSettingState(next)
      if (!ready) {
        failedKeyRef.current = null
        setRetryCount((n) => n + 1)
      }
    },
    [config.locales, ready],
  )

  const activeMessages = ready && loaded.locale === resolvedLocale ? loaded.messages : config.defaultMessages

  const t = useCallback(
    (key: string, params?: Record<string, string | number>): string => {
      const hasActive = Object.prototype.hasOwnProperty.call(activeMessages, key)
      const entry = hasActive ? activeMessages[key] : config.defaultMessages[key]
      if (!entry) return key
      return formatMessage(hasActive ? effectiveLocale : config.defaultLocale, entry, params)
    },
    [activeMessages, config.defaultLocale, config.defaultMessages, effectiveLocale],
  )

  const tRich = useCallback(
    (
      key: string,
      tags: Record<string, RichTagRenderer>,
      params?: Record<string, string | number>,
    ): ReactNode => {
      const hasActive = Object.prototype.hasOwnProperty.call(activeMessages, key)
      const entry = hasActive ? activeMessages[key] : config.defaultMessages[key]
      if (!entry) return key
      return renderRichMessage(
        hasActive ? effectiveLocale : config.defaultLocale,
        entry,
        tags,
        params,
      )
    },
    [activeMessages, config.defaultLocale, config.defaultMessages, effectiveLocale],
  )

  const formatNumber = useCallback(
    (value: number, options?: Intl.NumberFormatOptions) =>
      new Intl.NumberFormat(effectiveLocale, options).format(value),
    [effectiveLocale],
  )

  const formatCurrency = useCallback(
    (
      value: number,
      currency: string,
      options?: Omit<Intl.NumberFormatOptions, 'style' | 'currency'>,
    ) =>
      new Intl.NumberFormat(effectiveLocale, {
        ...options,
        style: 'currency',
        currency,
      }).format(value),
    [effectiveLocale],
  )

  const formatDate = useCallback(
    (value: Date | number, options?: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(effectiveLocale, options).format(value),
    [effectiveLocale],
  )

  const formatRelativeTime = useCallback(
    (value: number, unit: Intl.RelativeTimeFormatUnit, options?: Intl.RelativeTimeFormatOptions) =>
      new Intl.RelativeTimeFormat(effectiveLocale, options).format(value, unit),
    [effectiveLocale],
  )

  const formatList = useCallback(
    (values: readonly string[], options?: Intl.ListFormatOptions) =>
      new Intl.ListFormat(effectiveLocale, options).format(values),
    [effectiveLocale],
  )

  const value = useMemo<I18nContextValue>(
    () => ({
      locale: effectiveLocale,
      setting,
      dir,
      isRtl: dir === 'rtl',
      locales: config.locales,
      manifest: config.manifest,
      ready,
      setLocale: setLocale as (next: LocaleSetting) => void,
      retry,
      t: t as I18nContextValue['t'],
      tRich: tRich as I18nContextValue['tRich'],
      formatNumber,
      formatCurrency,
      formatDate,
      formatRelativeTime,
      formatList,
    }),
    [
      config.locales,
      config.manifest,
      dir,
      effectiveLocale,
      formatCurrency,
      formatDate,
      formatList,
      formatNumber,
      formatRelativeTime,
      ready,
      retry,
      setLocale,
      setting,
      t,
      tRich,
    ],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext)
  if (!ctx) {
    throw new Error('useI18n() must be used inside <I18nProvider>.')
  }
  return ctx
}

export function useT(): I18nContextValue['t'] {
  return useI18n().t
}

export function useDirection(): { dir: TextDirection; isRtl: boolean } {
  const { dir, isRtl } = useI18n()
  return { dir, isRtl }
}

export function createTypedI18n<
  TDefaultLocale extends string,
  TLocale extends string,
  TMessages extends MessageCatalog,
  TParams extends Record<
    Extract<keyof TMessages, string>,
    Record<string, string | number> | undefined
  >,
  TRichTags extends Partial<Record<Extract<keyof TMessages, string>, string>>,
>(config: I18nConfig<TDefaultLocale, TLocale, TMessages, TParams, TRichTags>) {
  type TKey = Extract<keyof TMessages, string>
  const staticFallback = createStaticFallbackContext(config)

  function TypedI18nProvider({ site, children }: { site?: string; children: ReactNode }) {
    return (
      <I18nProvider config={config} site={site}>
        {children}
      </I18nProvider>
    )
  }

  function useTypedI18n(): I18nContextValue<TLocale, TKey, TParams, TRichTags> {
    const ctx = useContext(I18nContext)
    if (!ctx) return staticFallback
    return ctx as unknown as I18nContextValue<TLocale, TKey, TParams, TRichTags>
  }

  function useTypedT(): I18nContextValue<TLocale, TKey, TParams, TRichTags>['t'] {
    return useTypedI18n().t
  }

  function useTypedDirection(): { dir: TextDirection; isRtl: boolean } {
    const { dir, isRtl } = useTypedI18n()
    return { dir, isRtl }
  }

  return {
    I18nProvider: TypedI18nProvider,
    useI18n: useTypedI18n,
    useT: useTypedT,
    useDirection: useTypedDirection,
  }
}
