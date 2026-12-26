export type TextDirection = 'ltr' | 'rtl'

export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other'

export type ExactPluralKey = `=${number}`

export type PluralMessage = Partial<Record<PluralCategory | ExactPluralKey, string>> & {
  other: string
}

export type MessageValue = string | PluralMessage

export type MessageCatalog = Record<string, MessageValue>

export type LocaleManifestEntry = {
  locale: string
  hash: string
  dir: TextDirection
  path: string
  nativeName: string
}

export type I18nConfig<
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
  readonly defaultLocale: TDefaultLocale
  readonly locales: readonly TLocale[]
  readonly defaultMessages: TMessages
  readonly manifest: Readonly<Record<TLocale, LocaleManifestEntry>>
  readonly _types?: {
    readonly params: TParams
    readonly richTags: TRichTags
  }
}

export const PLURAL_CATEGORIES: readonly PluralCategory[] = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
]

const PLURAL_CATEGORY_SET = new Set<string>(PLURAL_CATEGORIES)
const EXACT_PLURAL_KEY_RE = /^=(?:0|[1-9]\d*)$/
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g
const MALFORMED_BRACE_RE = /\{\{|\}\}/
const RICH_TAG_TOKEN_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9_-]*)>/g

// Complete ISO-639 / script fallback sets for RTL languages in case a host JS runtime
// does not expose Intl.Locale#getTextInfo() / textInfo.
const RTL_LANGUAGES = new Set([
  'ar',
  'arc',
  'ckb',
  'dv',
  'fa',
  'he',
  'iw',
  'khw',
  'ks',
  'lrc',
  'mzn',
  'nqo',
  'pnb',
  'ps',
  'sd',
  'ug',
  'ur',
  'yi',
])

const RTL_SCRIPTS = new Set(['Arab', 'Hebr', 'Syrc', 'Thaa', 'Nkoo', 'Adlm', 'Mand'])

// Legacy/store alias normalization (e.g. Google Play's legacy `iw` -> `he`, `in` -> `id`).
const LEGACY_LANGUAGE_ALIASES: Record<string, string> = {
  iw: 'he',
  in: 'id',
  ji: 'yi',
}

// Common region-to-script mappings so `zh-CN` matches `zh-Hans` and `zh-TW`/`zh-HK` match `zh-Hant`.
const REGION_SCRIPT_HINTS: Record<string, Record<string, string>> = {
  zh: {
    CN: 'Hans',
    SG: 'Hans',
    MY: 'Hans',
    TW: 'Hant',
    HK: 'Hant',
    MO: 'Hant',
  },
}

const LATIN_AMERICAN_SPANISH_REGIONS = new Set([
  'AR',
  'BO',
  'CL',
  'CO',
  'CR',
  'CU',
  'DO',
  'EC',
  'SV',
  'GT',
  'HN',
  'MX',
  'NI',
  'PA',
  'PY',
  'PE',
  'PR',
  'UY',
  'VE',
  '419',
])

const APP_LOCALE_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z]{4})?(?:-(?:[a-zA-Z]{2}|\d{3}))?$/

export function normalizeLocaleTag(raw: string): string {
  const trimmed = raw.trim().replaceAll('_', '-')
  if (!trimmed) {
    throw new Error('disposabl.json: locale tag cannot be empty')
  }
  if (!APP_LOCALE_RE.test(trimmed)) {
    throw new Error(
      `disposabl.json: invalid BCP-47 locale "${raw}" (examples: "en", "ar", "es-419", "pt-BR", "zh-Hans")`,
    )
  }
  const parts = trimmed.split('-')
  const lowerPrimary = parts[0]?.toLowerCase() ?? ''
  if (lowerPrimary in LEGACY_LANGUAGE_ALIASES) {
    parts[0] = LEGACY_LANGUAGE_ALIASES[lowerPrimary]
  }
  const candidate = parts.join('-')
  try {
    const canonical = Intl.getCanonicalLocales(candidate)[0]
    if (!canonical || !APP_LOCALE_RE.test(canonical)) throw new Error('invalid canonical locale')
    return canonical
  } catch {
    throw new Error(
      `disposabl.json: invalid BCP-47 locale "${raw}" (examples: "en", "ar", "es-419", "pt-BR", "zh-Hans")`,
    )
  }
}

export function resolveLocales(raw?: readonly string[]): string[] {
  if (raw === undefined) return ['en']
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('disposabl.json: locales must be a non-empty array of BCP-47 tags (e.g. ["en"])')
  }
  const seen = new Set<string>()
  const resolved: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new Error('disposabl.json: every entry in locales must be a string')
    }
    const canonical = normalizeLocaleTag(item)
    const key = canonical.toLowerCase()
    if (seen.has(key)) {
      throw new Error(`disposabl.json: duplicate locale "${canonical}"`)
    }
    seen.add(key)
    resolved.push(canonical)
  }
  return resolved
}

export function getLocaleDirection(locale: string): TextDirection {
  try {
    const parsed = new Intl.Locale(locale)
    const getTextInfo = Reflect.get(parsed, 'getTextInfo')
    const info =
      typeof getTextInfo === 'function' ? getTextInfo.call(parsed) : Reflect.get(parsed, 'textInfo')
    if (info && typeof info === 'object' && 'direction' in info) {
      const dir = (info as { direction?: unknown }).direction
      if (dir === 'rtl' || dir === 'ltr') return dir
    }
    if (parsed.script && RTL_SCRIPTS.has(parsed.script)) return 'rtl'
    if (RTL_LANGUAGES.has(parsed.language.toLowerCase())) return 'rtl'
    return 'ltr'
  } catch {
    const primary = locale.trim().replaceAll('_', '-').split('-')[0]?.toLowerCase() ?? ''
    return RTL_LANGUAGES.has(primary) ? 'rtl' : 'ltr'
  }
}

export function getLocaleNativeName(locale: string): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const display = new Intl.DisplayNames([locale], { type: 'language' })
      const label = display.of(locale)
      if (label && label.trim()) {
        return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1)
      }
    }
  } catch {
    // Fall back to BCP-47 tag if DisplayNames rejects the tag on an older host.
  }
  return locale
}

export function getRequiredPluralCategories(locale: string): PluralCategory[] {
  try {
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories
    const set = new Set<string>(categories)
    const ordered = PLURAL_CATEGORIES.filter((cat) => set.has(cat))
    return ordered.length ? ordered : ['other']
  } catch {
    return ['one', 'other']
  }
}

function parseLocaleParts(tag: string): { language: string; script?: string; region?: string } {
  const normalized = tag.trim().replaceAll('_', '-')
  const [first, ...rest] = normalized.split('-')
  const primary = LEGACY_LANGUAGE_ALIASES[first?.toLowerCase() ?? ''] ?? first?.toLowerCase() ?? ''
  const candidate = [primary, ...rest].filter(Boolean).join('-')
  try {
    const loc = new Intl.Locale(candidate)
    const script =
      loc.script ?? (loc.region ? REGION_SCRIPT_HINTS[loc.language]?.[loc.region] : undefined)
    return {
      language: loc.language.toLowerCase(),
      script,
      region: loc.region?.toUpperCase(),
    }
  } catch {
    return { language: primary }
  }
}

export function matchSupportedLocale(
  candidates: readonly string[],
  supported: readonly string[],
  fallback: string,
): string {
  if (!supported.length) return fallback
  const byLower = new Map<string, string>()
  const parsedSupported = supported.map((tag) => {
    const parts = parseLocaleParts(tag)
    byLower.set(tag.toLowerCase(), tag)
    return { tag, ...parts }
  })

  for (const rawCandidate of candidates) {
    if (!rawCandidate || typeof rawCandidate !== 'string') continue
    const normalizedLower = rawCandidate.trim().replaceAll('_', '-').toLowerCase()
    const exact = byLower.get(normalizedLower)
    if (exact) return exact

    const parts = parseLocaleParts(rawCandidate)
    if (!parts.language) continue

    // 1. Exact language + script + region
    if (parts.script && parts.region) {
      const hit = parsedSupported.find(
        (s) => s.language === parts.language && s.script === parts.script && s.region === parts.region,
      )
      if (hit) return hit.tag
    }

    // 2. Language + script (e.g. zh-TW -> zh-Hant, zh-CN -> zh-Hans)
    if (parts.script) {
      const hit = parsedSupported.find(
        (s) => s.language === parts.language && s.script === parts.script && !s.region,
      )
      if (hit) return hit.tag
      const hitAnyRegion = parsedSupported.find(
        (s) => s.language === parts.language && s.script === parts.script,
      )
      if (hitAnyRegion) return hitAnyRegion.tag
    }

    // 3. Language + region (e.g. pt-BR, en-GB, es-MX -> es-419)
    if (parts.region) {
      const hitRegion = parsedSupported.find(
        (s) => s.language === parts.language && s.region === parts.region,
      )
      if (hitRegion) return hitRegion.tag
      if (parts.language === 'es' && LATIN_AMERICAN_SPANISH_REGIONS.has(parts.region)) {
        const hit419 = parsedSupported.find((s) => s.language === 'es' && s.region === '419')
        if (hit419) return hit419.tag
      }
    }

    // 4. Bare language subtag (e.g. ar-SA -> ar, en-AU -> en)
    const hitBare = parsedSupported.find(
      (s) => s.language === parts.language && !s.script && !s.region,
    )
    if (hitBare) return hitBare.tag

    // 5. Same language with another region (e.g. en-GB -> en-US, es-AR -> es-ES)
    const hitSameLang = parsedSupported.find((s) => s.language === parts.language)
    if (hitSameLang) return hitSameLang.tag
  }

  return fallback
}

export function extractPlaceholders(text: string): { placeholders: string[]; malformed: boolean } {
  const names = new Set<string>()
  const stripped = text.replace(PLACEHOLDER_RE, (_, name: string) => {
    names.add(name)
    return ''
  })
  return {
    placeholders: [...names].sort(),
    malformed: MALFORMED_BRACE_RE.test(stripped),
  }
}

export type RichSegment =
  | { type: 'text'; text: string }
  | { type: 'tag'; name: string; text: string }

export function parseRichSegments(text: string): { segments: RichSegment[]; malformed: boolean } {
  const segments: RichSegment[] = []
  let cursor = 0
  let openTag: { name: string; contentStart: number } | null = null
  let malformed = false

  RICH_TAG_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = RICH_TAG_TOKEN_RE.exec(text)) !== null) {
    const isClosing = match[1] === '/'
    const name = match[2]
    if (!isClosing) {
      if (openTag) {
        // Nested rich tags are intentionally disallowed to keep translation markup flat and safe.
        malformed = true
        break
      }
      if (match.index > cursor) {
        segments.push({ type: 'text', text: text.slice(cursor, match.index) })
      }
      openTag = { name, contentStart: match.index + match[0].length }
      cursor = openTag.contentStart
    } else {
      if (!openTag || openTag.name !== name) {
        malformed = true
        break
      }
      segments.push({
        type: 'tag',
        name,
        text: text.slice(openTag.contentStart, match.index),
      })
      openTag = null
      cursor = match.index + match[0].length
    }
  }

  if (openTag) malformed = true
  if (malformed) {
    return { segments: [{ type: 'text', text }], malformed: true }
  }
  if (cursor < text.length) {
    segments.push({ type: 'text', text: text.slice(cursor) })
  }
  return { segments, malformed: false }
}

export function extractRichTags(text: string): { tags: string[]; malformed: boolean } {
  const { segments, malformed } = parseRichSegments(text)
  if (malformed) return { tags: [], malformed: true }
  const names = new Set<string>()
  for (const segment of segments) {
    if (segment.type === 'tag') names.add(segment.name)
  }
  return { tags: [...names].sort(), malformed: false }
}

export function isPluralMessage(value: unknown): value is PluralMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return typeof (value as Record<string, unknown>).other === 'string'
}

export function isValidPluralKey(key: string): boolean {
  return PLURAL_CATEGORY_SET.has(key) || EXACT_PLURAL_KEY_RE.test(key)
}

export function interpolateText(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template
  return template.replace(PLACEHOLDER_RE, (full, name: string) => {
    const value = params[name]
    return value === undefined ? full : String(value)
  })
}

export function selectMessageTemplate(
  locale: string,
  entry: MessageValue,
  params?: Record<string, string | number>,
): string {
  if (typeof entry === 'string') {
    return entry
  }
  const rawCount = params?.count
  const count = typeof rawCount === 'number' ? rawCount : Number(rawCount ?? 0)
  const exactKey = `=${count}` as ExactPluralKey
  if (Number.isFinite(count) && typeof entry[exactKey] === 'string') {
    return entry[exactKey]
  }
  let category: PluralCategory = 'other'
  try {
    const selected = new Intl.PluralRules(locale).select(Number.isFinite(count) ? count : 0)
    if (PLURAL_CATEGORY_SET.has(selected)) category = selected as PluralCategory
  } catch {
    category = count === 1 ? 'one' : 'other'
  }
  return entry[category] ?? entry.other
}

export function formatMessage(
  locale: string,
  entry: MessageValue,
  params?: Record<string, string | number>,
): string {
  return interpolateText(selectMessageTemplate(locale, entry, params), params)
}

export type I18nIssueCode =
  | 'missing_file'
  | 'invalid_json'
  | 'empty_catalog'
  | 'invalid_key'
  | 'invalid_value'
  | 'empty_value'
  | 'missing_key'
  | 'extra_key'
  | 'type_mismatch'
  | 'malformed_placeholder'
  | 'placeholder_mismatch'
  | 'malformed_tag'
  | 'tag_mismatch'
  | 'invalid_plural_category'
  | 'missing_plural_category'

export type I18nIssue = {
  code: I18nIssueCode
  locale: string
  key?: string
  file?: string
  message: string
}

export type MissingTranslationEntry = {
  key: string
  source: MessageValue
  placeholders: string[]
  tags: string[]
  isPlural: boolean
  requiredPluralCategories?: PluralCategory[]
  missingPluralCategories?: PluralCategory[]
  reason: string
}

export type I18nValidationResult = {
  ok: boolean
  defaultLocale: string
  locales: string[]
  baseKeyCount: number
  requiredPluralCategories: Record<string, PluralCategory[]>
  issues: I18nIssue[]
  missingByLocale: Record<string, MissingTranslationEntry[]>
}

type KeyMeta = {
  isPlural: boolean
  placeholders: string[]
  requiredPerFormPlaceholders: string[]
  tags: string[]
  requiredPerFormTags: string[]
  exactOverrides: Record<string, { placeholders: string[]; tags: string[] }>
  source: MessageValue
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx])
}

export function validateCatalogs(options: {
  locales: readonly string[]
  catalogs: Record<string, unknown>
  localeFiles?: Record<string, string>
}): I18nValidationResult {
  const locales = resolveLocales(options.locales)
  const defaultLocale = locales[0]
  const issues: I18nIssue[] = []
  const missingByLocale: Record<string, MissingTranslationEntry[]> = {}
  const requiredPluralCategories: Record<string, PluralCategory[]> = {}

  for (const locale of locales) {
    requiredPluralCategories[locale] = getRequiredPluralCategories(locale)
  }

  const fileFor = (locale: string) => options.localeFiles?.[locale] ?? `locales/${locale}.json`

  const rawBase = options.catalogs[defaultLocale]
  if (rawBase === undefined) {
    issues.push({
      code: 'missing_file',
      locale: defaultLocale,
      file: fileFor(defaultLocale),
      message: `Missing default locale file ${fileFor(defaultLocale)}.`,
    })
    return {
      ok: false,
      defaultLocale,
      locales,
      baseKeyCount: 0,
      requiredPluralCategories,
      issues,
      missingByLocale,
    }
  }

  if (!isPlainObject(rawBase)) {
    issues.push({
      code: 'invalid_json',
      locale: defaultLocale,
      file: fileFor(defaultLocale),
      message: `${fileFor(defaultLocale)} must export a flat JSON object of translation keys.`,
    })
    return {
      ok: false,
      defaultLocale,
      locales,
      baseKeyCount: 0,
      requiredPluralCategories,
      issues,
      missingByLocale,
    }
  }

  const baseEntries = Object.entries(rawBase)
  if (baseEntries.length === 0) {
    issues.push({
      code: 'empty_catalog',
      locale: defaultLocale,
      file: fileFor(defaultLocale),
      message: `${fileFor(defaultLocale)} must contain at least one translation key.`,
    })
  }

  const baseMeta = new Map<string, KeyMeta>()
  const baseRequiredPlurals = requiredPluralCategories[defaultLocale]

  for (const [key, value] of baseEntries) {
    if (!key.trim() || /\s/.test(key)) {
      issues.push({
        code: 'invalid_key',
        locale: defaultLocale,
        key,
        file: fileFor(defaultLocale),
        message: `Invalid translation key "${key}" (keys cannot be empty or contain whitespace).`,
      })
      continue
    }

    if (typeof value === 'string') {
      if (!value.trim()) {
        issues.push({
          code: 'empty_value',
          locale: defaultLocale,
          key,
          file: fileFor(defaultLocale),
          message: `Default locale key "${key}" cannot be empty.`,
        })
        continue
      }
      const { placeholders, malformed: badBraces } = extractPlaceholders(value)
      if (badBraces) {
        issues.push({
          code: 'malformed_placeholder',
          locale: defaultLocale,
          key,
          file: fileFor(defaultLocale),
          message: `Malformed placeholder braces in ${defaultLocale} key "${key}". Use {{paramName}}.`,
        })
      }
      const { tags, malformed: badTags } = extractRichTags(value)
      if (badTags) {
        issues.push({
          code: 'malformed_tag',
          locale: defaultLocale,
          key,
          file: fileFor(defaultLocale),
          message: `Malformed rich text tag in ${defaultLocale} key "${key}". Use balanced flat <tag>...</tag> pairs.`,
        })
      }
      baseMeta.set(key, {
        isPlural: false,
        placeholders,
        requiredPerFormPlaceholders: placeholders,
        tags,
        requiredPerFormTags: tags,
        exactOverrides: {},
        source: value,
      })
      continue
    }

    if (isPlainObject(value)) {
      const placeholderUnion = new Set<string>(['count'])
      const tagUnion = new Set<string>()
      const perFormPlaceholders: Array<Set<string>> = []
      const perFormTags: Array<Set<string>> = []
      const exactOverrides: Record<string, { placeholders: string[]; tags: string[] }> = {}
      let validObject = true

      for (const [formKey, formValue] of Object.entries(value)) {
        if (!isValidPluralKey(formKey)) {
          issues.push({
            code: 'invalid_plural_category',
            locale: defaultLocale,
            key,
            file: fileFor(defaultLocale),
            message: `Invalid plural form "${formKey}" in ${defaultLocale} key "${key}". Allowed: ${PLURAL_CATEGORIES.join(', ')} or =<n>.`,
          })
          validObject = false
          continue
        }
        if (typeof formValue !== 'string' || !formValue.trim()) {
          issues.push({
            code: 'empty_value',
            locale: defaultLocale,
            key,
            file: fileFor(defaultLocale),
            message: `Plural form "${formKey}" in ${defaultLocale} key "${key}" must be a non-empty string.`,
          })
          validObject = false
          continue
        }
        const { placeholders, malformed: badBraces } = extractPlaceholders(formValue)
        if (badBraces) {
          issues.push({
            code: 'malformed_placeholder',
            locale: defaultLocale,
            key,
            file: fileFor(defaultLocale),
            message: `Malformed placeholder braces in ${defaultLocale} key "${key}.${formKey}".`,
          })
        }
        for (const p of placeholders) placeholderUnion.add(p)

        const { tags, malformed: badTags } = extractRichTags(formValue)
        if (badTags) {
          issues.push({
            code: 'malformed_tag',
            locale: defaultLocale,
            key,
            file: fileFor(defaultLocale),
            message: `Malformed rich text tag in ${defaultLocale} key "${key}.${formKey}".`,
          })
        }
        for (const t of tags) tagUnion.add(t)

        if (baseRequiredPlurals.includes(formKey as PluralCategory)) {
          perFormPlaceholders.push(new Set(placeholders))
          perFormTags.push(new Set(tags))
        } else if (EXACT_PLURAL_KEY_RE.test(formKey)) {
          exactOverrides[formKey] = {
            placeholders: placeholders.filter((p) => p !== 'count'),
            tags,
          }
        }
      }

      for (const required of baseRequiredPlurals) {
        const entryVal = value[required]
        if (typeof entryVal !== 'string' || !entryVal.trim()) {
          issues.push({
            code: 'missing_plural_category',
            locale: defaultLocale,
            key,
            file: fileFor(defaultLocale),
            message: `Missing required plural form "${required}" in ${defaultLocale} key "${key}" (required for ${defaultLocale}: ${baseRequiredPlurals.join(', ')}).`,
          })
          validObject = false
        }
      }

      if (validObject && isPluralMessage(value)) {
        const requiredPerFormPlaceholders = [...placeholderUnion]
          .filter(
            (p) =>
              p !== 'count' &&
              perFormPlaceholders.length > 0 &&
              perFormPlaceholders.every((set) => set.has(p)),
          )
          .sort()
        const requiredPerFormTags = [...tagUnion]
          .filter((t) => perFormTags.length > 0 && perFormTags.every((set) => set.has(t)))
          .sort()
        baseMeta.set(key, {
          isPlural: true,
          placeholders: [...placeholderUnion].sort(),
          requiredPerFormPlaceholders,
          tags: [...tagUnion].sort(),
          requiredPerFormTags,
          exactOverrides,
          source: value,
        })
      }
      continue
    }

    issues.push({
      code: 'invalid_value',
      locale: defaultLocale,
      key,
      file: fileFor(defaultLocale),
      message: `Key "${key}" in ${defaultLocale} must be a string or plural object ({ other, ... }).`,
    })
  }

  for (const locale of locales) {
    if (locale === defaultLocale) continue
    const file = fileFor(locale)
    const rawTarget = options.catalogs[locale]
    const localePlurals = requiredPluralCategories[locale]
    const missingForLocale: MissingTranslationEntry[] = []

    if (rawTarget === undefined) {
      issues.push({
        code: 'missing_file',
        locale,
        file,
        message: `Missing locale file ${file} (${baseMeta.size} keys to translate from ${defaultLocale}).`,
      })
      for (const [key, meta] of baseMeta) {
        missingForLocale.push({
          key,
          source: meta.source,
          placeholders: meta.placeholders,
          tags: meta.tags,
          isPlural: meta.isPlural,
          ...(meta.isPlural ? { requiredPluralCategories: localePlurals } : {}),
          reason: 'missing_file',
        })
      }
      missingByLocale[locale] = missingForLocale
      continue
    }

    if (!isPlainObject(rawTarget)) {
      issues.push({
        code: 'invalid_json',
        locale,
        file,
        message: `${file} must be a JSON object.`,
      })
      continue
    }

    for (const targetKey of Object.keys(rawTarget)) {
      if (!baseMeta.has(targetKey)) {
        issues.push({
          code: 'extra_key',
          locale,
          key: targetKey,
          file,
          message: `Unknown key "${targetKey}" in ${file} (not present in default locale ${defaultLocale}).`,
        })
      }
    }

    for (const [key, meta] of baseMeta) {
      const targetValue = rawTarget[key]
      if (targetValue === undefined) {
        issues.push({
          code: 'missing_key',
          locale,
          key,
          file,
          message: `Missing translation key "${key}" in ${file}.`,
        })
        missingForLocale.push({
          key,
          source: meta.source,
          placeholders: meta.placeholders,
          tags: meta.tags,
          isPlural: meta.isPlural,
          ...(meta.isPlural ? { requiredPluralCategories: localePlurals } : {}),
          reason: 'missing_key',
        })
        continue
      }

      if (!meta.isPlural) {
        if (typeof targetValue !== 'string') {
          issues.push({
            code: 'type_mismatch',
            locale,
            key,
            file,
            message: `Key "${key}" in ${file} must be a string (matching ${defaultLocale}).`,
          })
          missingForLocale.push({
            key,
            source: meta.source,
            placeholders: meta.placeholders,
            tags: meta.tags,
            isPlural: false,
            reason: 'type_mismatch',
          })
          continue
        }
        if (!targetValue.trim()) {
          issues.push({
            code: 'empty_value',
            locale,
            key,
            file,
            message: `Key "${key}" in ${file} cannot be empty.`,
          })
          missingForLocale.push({
            key,
            source: meta.source,
            placeholders: meta.placeholders,
            tags: meta.tags,
            isPlural: false,
            reason: 'empty_value',
          })
          continue
        }

        const { placeholders, malformed: badBraces } = extractPlaceholders(targetValue)
        if (badBraces) {
          issues.push({
            code: 'malformed_placeholder',
            locale,
            key,
            file,
            message: `Malformed placeholder braces in ${file} key "${key}".`,
          })
        } else if (!sameStringList(placeholders, meta.placeholders)) {
          issues.push({
            code: 'placeholder_mismatch',
            locale,
            key,
            file,
            message: `Placeholder mismatch in ${file} key "${key}": expected [${meta.placeholders.join(', ')}], got [${placeholders.join(', ')}].`,
          })
        }

        const { tags, malformed: badTags } = extractRichTags(targetValue)
        if (badTags) {
          issues.push({
            code: 'malformed_tag',
            locale,
            key,
            file,
            message: `Malformed rich text tag in ${file} key "${key}".`,
          })
        } else if (!sameStringList(tags, meta.tags)) {
          issues.push({
            code: 'tag_mismatch',
            locale,
            key,
            file,
            message: `Rich tag mismatch in ${file} key "${key}": expected [${meta.tags.join(', ')}], got [${tags.join(', ')}].`,
          })
        }
        continue
      }

      // Plural message validation
      if (!isPlainObject(targetValue)) {
        issues.push({
          code: 'type_mismatch',
          locale,
          key,
          file,
          message: `Key "${key}" in ${file} must be a plural object with categories [${localePlurals.join(', ')}].`,
        })
        missingForLocale.push({
          key,
          source: meta.source,
          placeholders: meta.placeholders,
          tags: meta.tags,
          isPlural: true,
          requiredPluralCategories: localePlurals,
          missingPluralCategories: localePlurals,
          reason: 'type_mismatch',
        })
        continue
      }

      const missingCats: PluralCategory[] = []
      const allowedPlaceholders = new Set(meta.placeholders)
      const requiredNonCountPlaceholders = meta.placeholders.filter((p) => p !== 'count')
      const seenNonCountPlaceholders = new Set<string>()
      const seenTags = new Set<string>()

      for (const [formKey, formVal] of Object.entries(targetValue)) {
        if (!isValidPluralKey(formKey)) {
          issues.push({
            code: 'invalid_plural_category',
            locale,
            key,
            file,
            message: `Invalid plural form "${formKey}" in ${file} key "${key}".`,
          })
          continue
        }
        if (typeof formVal !== 'string' || !formVal.trim()) {
          issues.push({
            code: 'empty_value',
            locale,
            key,
            file,
            message: `Plural form "${formKey}" in ${file} key "${key}" must be a non-empty string.`,
          })
          continue
        }

        const isExactOverride = EXACT_PLURAL_KEY_RE.test(formKey)
        const baseExact = isExactOverride ? meta.exactOverrides[formKey] : undefined

        const { placeholders, malformed: badBraces } = extractPlaceholders(formVal)
        if (badBraces) {
          issues.push({
            code: 'malformed_placeholder',
            locale,
            key,
            file,
            message: `Malformed placeholder braces in ${file} key "${key}.${formKey}".`,
          })
        } else {
          const unknown = placeholders.filter((p) => !allowedPlaceholders.has(p))
          if (unknown.length) {
            issues.push({
              code: 'placeholder_mismatch',
              locale,
              key,
              file,
              message: `Unknown placeholder(s) [${unknown.join(', ')}] in ${file} key "${key}.${formKey}".`,
            })
          }
          const requiredForThisForm = isExactOverride
            ? (baseExact?.placeholders ?? [])
            : meta.requiredPerFormPlaceholders
          const missingInForm = requiredForThisForm.filter((p) => !placeholders.includes(p))
          if (missingInForm.length) {
            issues.push({
              code: 'placeholder_mismatch',
              locale,
              key,
              file,
              message: `Plural form "${key}.${formKey}" in ${file} is missing required placeholder(s): [${missingInForm.join(', ')}].`,
            })
          }
          for (const p of placeholders) {
            if (p !== 'count') seenNonCountPlaceholders.add(p)
          }
        }

        const { tags, malformed: badTags } = extractRichTags(formVal)
        if (badTags) {
          issues.push({
            code: 'malformed_tag',
            locale,
            key,
            file,
            message: `Malformed rich text tag in ${file} key "${key}.${formKey}".`,
          })
        } else {
          const unknownTags = tags.filter((t) => !meta.tags.includes(t))
          if (unknownTags.length) {
            issues.push({
              code: 'tag_mismatch',
              locale,
              key,
              file,
              message: `Unknown rich tag(s) [${unknownTags.join(', ')}] in ${file} key "${key}.${formKey}".`,
            })
          }
          const requiredTagsForThisForm = isExactOverride
            ? (baseExact?.tags ?? [])
            : meta.requiredPerFormTags
          const missingTagsInForm = requiredTagsForThisForm.filter((t) => !tags.includes(t))
          if (missingTagsInForm.length) {
            issues.push({
              code: 'tag_mismatch',
              locale,
              key,
              file,
              message: `Plural form "${key}.${formKey}" in ${file} is missing required rich tag(s): [${missingTagsInForm.join(', ')}].`,
            })
          }
          for (const t of tags) seenTags.add(t)
        }
      }

      for (const req of localePlurals) {
        const val = targetValue[req]
        if (typeof val !== 'string' || !val.trim()) {
          missingCats.push(req)
          issues.push({
            code: 'missing_plural_category',
            locale,
            key,
            file,
            message: `Missing required plural form "${req}" in ${file} key "${key}" (required for ${locale}: ${localePlurals.join(', ')}).`,
          })
        }
      }

      const missingNonCount = requiredNonCountPlaceholders.filter(
        (p) => !seenNonCountPlaceholders.has(p),
      )
      if (missingNonCount.length) {
        issues.push({
          code: 'placeholder_mismatch',
          locale,
          key,
          file,
          message: `Plural key "${key}" in ${file} is missing placeholder(s): [${missingNonCount.join(', ')}].`,
        })
      }

      const missingTags = meta.tags.filter((t) => !seenTags.has(t))
      if (missingTags.length) {
        issues.push({
          code: 'tag_mismatch',
          locale,
          key,
          file,
          message: `Plural key "${key}" in ${file} is missing rich tag(s): [${missingTags.join(', ')}].`,
        })
      }

      if (missingCats.length) {
        missingForLocale.push({
          key,
          source: meta.source,
          placeholders: meta.placeholders,
          tags: meta.tags,
          isPlural: true,
          requiredPluralCategories: localePlurals,
          missingPluralCategories: missingCats,
          reason: 'missing_plural_category',
        })
      }
    }

    if (missingForLocale.length) {
      missingByLocale[locale] = missingForLocale
    }
  }

  return {
    ok: issues.length === 0,
    defaultLocale,
    locales,
    baseKeyCount: baseMeta.size,
    requiredPluralCategories,
    issues,
    missingByLocale,
  }
}

export function formatValidationError(result: I18nValidationResult): string {
  const lines: string[] = [
    `i18n check failed (disposabl.json locales: ${result.locales.join(', ')}):`,
  ]
  const limit = 20
  for (const issue of result.issues.slice(0, limit)) {
    lines.push(`  - [${issue.locale}] ${issue.message}`)
  }
  if (result.issues.length > limit) {
    lines.push(`  - ...and ${result.issues.length - limit} more issue(s)`)
  }
  const missingLocales = Object.keys(result.missingByLocale)
  if (missingLocales.length) {
    lines.push(
      `Next step: run \`disposabl-kit i18n check --json\` to inspect every missing key & required plural category, translate into apps/app/locales/<locale>.json (see node_modules/@disposabl/kit/docs/i18n.md), and re-run \`one check\`.`,
    )
  } else {
    lines.push(
      `Next step: fix the catalog issue(s) in apps/app/locales/*.json (see node_modules/@disposabl/kit/docs/i18n.md) and re-run \`one check\`.`,
    )
  }
  return lines.join('\n')
}
