import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ContentTopbar,
  KC_BADGE_CLASS,
  KC_BTN_CLASS,
  KC_BTN_PRIMARY_CLASS,
  KC_DRAWER_BACKDROP_CLASS,
  KC_HIDE_MOBILE_CLASS,
  KC_KBD_CLASS,
  KC_NAV_LINK_CLASS,
  KC_PAGE_CLASS,
  SearchIcon,
} from '../content/Topbar.web'
import {
  buildCurlSnippet,
  buildExampleInput,
  buildExampleValue,
  buildFetchSnippet,
  buildPythonSnippet,
  formatEndpointMarkdown,
  formatOpenApiMarkdown,
  formatQueryUrl,
  formatSchemaType,
} from './helpers'
import type { OpenApiDocument, OpenApiEndpointItem, OpenApiJsonSchema } from './types'

const SESSION_KEY_STORAGE = 'disposabl_openapi_bearer'

const stripApiPrefix = (path: string) => path.replace(/^\/api(?=\/|$)/, '') || '/'

const OA_META_CARD_CLASS =
  'flex min-w-0 flex-col gap-1.5 rounded-[var(--radius,12px)] border border-border bg-card px-3.5 py-3'
const OA_META_LABEL_CLASS =
  'text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase'
const OA_INLINE_INPUT_CLASS =
  'h-9 min-w-0 flex-1 rounded-lg border border-border bg-muted px-2.5 font-mono text-[12.5px] text-foreground outline-none focus:border-foreground'
const OA_INLINE_LINK_CLASS =
  'inline-flex min-h-8 items-center rounded-lg border border-border bg-muted px-2.5 font-mono text-xs text-foreground no-underline hover:border-input'
const OA_PILL_BASE =
  'inline-flex h-8 cursor-pointer items-center rounded-full border px-2.5 font-sans text-xs font-semibold'
const OA_PILL_INACTIVE = `${OA_PILL_BASE} border-border bg-transparent text-muted-foreground hover:border-input hover:text-foreground`
const OA_PILL_ACTIVE = `${OA_PILL_BASE} border-transparent bg-primary text-primary-foreground`
const OA_SUBHEAD_CLASS =
  'm-0 mb-1.5 text-[11.5px] font-semibold tracking-[0.04em] text-muted-foreground uppercase'
const OA_SCHEMA_BOX_CLASS =
  'overflow-hidden rounded-[var(--radius,12px)] border border-border bg-card'
const OA_SCHEMA_ROW_CLASS =
  'flex flex-col gap-[3px] border-b border-border px-[13px] py-[9px] last:border-b-0'

function methodBadgeClass(method: string, large = false) {
  const m = method.toLowerCase()
  const size = large
    ? 'h-6 min-w-[52px] px-2 text-[11.5px]'
    : 'h-5 min-w-[44px] px-1.5 text-[10.5px]'
  const color =
    m === 'get'
      ? 'bg-[light-dark(#e9f5ee,#0f261b)] text-[light-dark(#146c43,#34d399)]'
      : m === 'post'
        ? 'bg-[light-dark(#eef4ff,#11203a)] text-[light-dark(#1d4ed8,#60a5fa)]'
        : m === 'put' || m === 'patch'
          ? 'bg-[light-dark(#fef6e4,#30220b)] text-[light-dark(#9a4d04,#fbbf24)]'
          : m === 'delete'
            ? 'bg-[light-dark(#fef1f2,#311519)] text-destructive'
            : 'bg-muted text-muted-foreground'
  return `inline-flex shrink-0 items-center justify-center rounded-md font-mono font-bold tracking-[0.02em] ${size} ${color}`
}

function SchemaTree({ schema, depth = 0 }: { schema?: OpenApiJsonSchema; depth?: number }) {
  if (!schema) {
    return <div className="px-[13px] py-[9px] font-mono text-[12.5px] text-muted-foreground">any</div>
  }
  if (schema.type === 'object' && schema.properties && Object.keys(schema.properties).length > 0) {
    const required = new Set(schema.required ?? [])
    return (
      <div>
        {Object.entries(schema.properties).map(([name, prop]) => (
          <div key={name} className={OA_SCHEMA_ROW_CLASS}>
            <div className="flex flex-wrap items-baseline gap-[7px]">
              <span className="font-mono text-[12.5px] font-semibold text-foreground">{name}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {formatSchemaType(prop)}
              </span>
              {required.has(name) ? (
                <span className="text-[11px] font-semibold text-destructive">required</span>
              ) : null}
            </div>
            {prop.description ? (
              <p className="m-0 text-[13px] text-muted-foreground">{prop.description}</p>
            ) : null}
            {depth < 2 &&
            prop.type === 'object' &&
            prop.properties &&
            Object.keys(prop.properties).length > 0 ? (
              <div className="mt-1.5 border-s-2 border-border ps-3">
                <SchemaTree schema={prop} depth={depth + 1} />
              </div>
            ) : null}
            {depth < 2 &&
            prop.type === 'array' &&
            prop.items?.type === 'object' &&
            prop.items.properties &&
            Object.keys(prop.items.properties).length > 0 ? (
              <div className="mt-1.5 border-s-2 border-border ps-3">
                <SchemaTree schema={prop.items} depth={depth + 1} />
              </div>
            ) : null}
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="px-[13px] py-[9px] font-mono text-[12.5px] text-muted-foreground">
      {formatSchemaType(schema)}
    </div>
  )
}

function EndpointPanel({
  endpoint,
  serverOrigin,
  apiKey,
}: {
  endpoint: OpenApiEndpointItem
  serverOrigin: string
  apiKey: string
}) {
  const [tab, setTab] = useState<'curl' | 'ts' | 'python' | 'response' | 'try'>('curl')
  const [copied, setCopied] = useState(false)
  const [payloadText, setPayloadText] = useState(() =>
    JSON.stringify(buildExampleInput(endpoint), null, 2),
  )
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<{ status: number; durationMs: number; body: string } | null>(
    null,
  )
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const exampleResponse = useMemo(
    () =>
      endpoint.responseSchema
        ? JSON.stringify(buildExampleValue(endpoint.responseSchema, 0), null, 2)
        : null,
    [endpoint.responseSchema],
  )

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  const snippet = useMemo(() => {
    if (tab === 'ts') return buildFetchSnippet(endpoint, serverOrigin)
    if (tab === 'python') return buildPythonSnippet(endpoint, serverOrigin)
    if (tab === 'response') return exampleResponse ?? '{}'
    return buildCurlSnippet(endpoint, serverOrigin)
  }, [tab, endpoint, serverOrigin, exampleResponse])

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet)
      setCopied(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  const runRequest = async () => {
    setErrorMsg(null)
    setSending(true)
    const started = performance.now()
    try {
      let parsed: Record<string, unknown> = {}
      const trimmed = payloadText.trim()
      if (trimmed) {
        const raw = JSON.parse(trimmed) as unknown
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('Arguments must be a JSON object.')
        }
        parsed = raw as Record<string, unknown>
      }
      const headers: Record<string, string> = {}
      if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
      const targetOrigin =
        typeof window !== 'undefined' && serverOrigin === window.location.origin ? '' : serverOrigin
      const url =
        endpoint.method === 'GET'
          ? formatQueryUrl(endpoint.path, parsed, targetOrigin)
          : `${targetOrigin}${endpoint.path}`
      const init: RequestInit = { method: endpoint.method, headers }
      if (endpoint.method !== 'GET') {
        headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(parsed)
      }
      const response = await fetch(url, init)
      const text = await response.text()
      let pretty = text
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        // Keep raw text when not JSON.
      }
      setResult({
        status: response.status,
        durationMs: Math.round(performance.now() - started),
        body: pretty || '(empty response)',
      })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Request failed')
    } finally {
      setSending(false)
    }
  }

  const tabs = [
    ['curl', 'cURL'],
    ['ts', 'TS'],
    ['python', 'Python'],
    ...(exampleResponse ? ([['response', 'Response']] as const) : []),
    ['try', 'Try it'],
  ] as const

  return (
    <div className="min-w-0 self-start overflow-hidden rounded-[14px] border border-border bg-muted">
      <div className="flex items-center justify-between gap-1.5 border-b border-border bg-card px-[9px] py-[7px]">
        <div
          className="flex flex-wrap items-center gap-0.5"
          role="tablist"
          aria-label={`Examples for ${endpoint.path}`}
        >
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`h-8 cursor-pointer rounded-[7px] border-0 px-[9px] font-sans text-xs hover:bg-muted hover:text-foreground ${
                tab === id
                  ? 'bg-muted font-semibold text-foreground'
                  : 'bg-transparent font-medium text-muted-foreground'
              }`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {tab !== 'try' ? (
          <button type="button" className={KC_BTN_CLASS} onClick={() => void copySnippet()}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        ) : null}
      </div>

      {tab !== 'try' ? (
        <pre className="m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.55] text-foreground">
          <code>{snippet}</code>
        </pre>
      ) : (
        <div className="flex flex-col gap-2.5 p-[13px]">
          <label className={OA_META_LABEL_CLASS} htmlFor={`try-${endpoint.id}`}>
            {endpoint.method === 'GET' ? 'Query arguments (JSON)' : 'Request body (JSON)'}
          </label>
          <textarea
            id={`try-${endpoint.id}`}
            className="min-h-[104px] w-full resize-y rounded-[10px] border border-border bg-card px-3 py-2.5 font-mono text-[12.5px] leading-normal text-foreground outline-none focus:border-foreground"
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            spellCheck={false}
          />
          <div className="flex items-center justify-between gap-2.5">
            <span className={OA_META_LABEL_CLASS}>
              {apiKey.trim() ? 'Bearer key set' : 'Set Bearer token above'}
            </span>
            <button
              type="button"
              className={KC_BTN_PRIMARY_CLASS}
              disabled={sending}
              onClick={() => void runRequest()}
            >
              {sending ? 'Sending…' : `Send ${endpoint.method}`}
            </button>
          </div>
          {errorMsg ? (
            <div className="flex items-center gap-2 font-mono text-xs font-bold tabular-nums text-destructive">
              {errorMsg}
            </div>
          ) : null}
          {result ? (
            <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
              <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                <span
                  className={
                    result.status >= 200 && result.status < 300
                      ? 'font-bold text-[light-dark(#146c43,#34d399)]'
                      : 'font-bold text-destructive'
                  }
                >
                  HTTP {result.status}
                </span>
                <span className={OA_META_LABEL_CLASS}>{result.durationMs} ms</span>
              </div>
              <pre className="m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.55] text-foreground">
                <code>{result.body}</code>
              </pre>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

function EndpointSection({
  endpoint,
  serverOrigin,
  apiKey,
}: {
  endpoint: OpenApiEndpointItem
  serverOrigin: string
  apiKey: string
}) {
  const [copiedMd, setCopiedMd] = useState(false)

  useEffect(() => {
    if (!copiedMd) return
    const timer = window.setTimeout(() => setCopiedMd(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copiedMd])

  const copyForLlm = async () => {
    try {
      await navigator.clipboard.writeText(formatEndpointMarkdown(endpoint, serverOrigin))
      setCopiedMd(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  return (
    <article
      id={endpoint.id}
      className="grid scroll-mt-[76px] grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] gap-6 border-b border-border py-6 last:border-b-0 max-[1120px]:grid-cols-[minmax(0,1fr)] max-[1120px]:gap-4"
      data-testid={`openapi-endpoint-${endpoint.operationId}`}
    >
      <div className="flex min-w-0 flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className={methodBadgeClass(endpoint.method, true)}>{endpoint.method}</span>
            <a
              href={`#${endpoint.id}`}
              className="inline-flex min-h-8 items-center break-words font-mono text-[14.5px] font-semibold text-foreground no-underline hover:underline hover:underline-offset-[3px]"
            >
              {stripApiPrefix(endpoint.path)}
            </a>
            {endpoint.destructive ? (
              <span className="inline-flex h-[22px] items-center rounded-md bg-[light-dark(#fef1f2,#311519)] px-2 font-mono text-[11.5px] font-semibold text-destructive">
                destructive
              </span>
            ) : null}
          </div>
          <button type="button" className={KC_BTN_CLASS} onClick={() => void copyForLlm()}>
            {copiedMd ? 'Copied' : 'Copy MD'}
          </button>
        </div>

        {endpoint.description ? (
          <p className="m-0 text-sm text-muted-foreground">{endpoint.description}</p>
        ) : null}

        <div className="flex flex-wrap gap-1.5">
          <span className="inline-flex h-[22px] items-center rounded-md bg-muted px-2 font-mono text-[11.5px] text-muted-foreground">
            scope: {endpoint.scope}
          </span>
          {endpoint.kind ? (
            <span className="inline-flex h-[22px] items-center rounded-md bg-muted px-2 font-mono text-[11.5px] text-muted-foreground">
              {endpoint.kind}
            </span>
          ) : null}
        </div>

        {endpoint.parameters.length > 0 ? (
          <div>
            <h3 className={OA_SUBHEAD_CLASS}>Query Parameters</h3>
            <div className={OA_SCHEMA_BOX_CLASS}>
              {endpoint.parameters.map((param) => (
                <div key={param.name} className={OA_SCHEMA_ROW_CLASS}>
                  <div className="flex flex-wrap items-baseline gap-[7px]">
                    <span className="font-mono text-[12.5px] font-semibold text-foreground">
                      {param.name}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {formatSchemaType(param.schema)}
                    </span>
                    {param.required ? (
                      <span className="text-[11px] font-semibold text-destructive">required</span>
                    ) : null}
                  </div>
                  {param.description ? (
                    <p className="m-0 text-[13px] text-muted-foreground">{param.description}</p>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {endpoint.requestSchema?.properties &&
        Object.keys(endpoint.requestSchema.properties).length > 0 ? (
          <div>
            <h3 className={OA_SUBHEAD_CLASS}>Body · application/json</h3>
            <div className={OA_SCHEMA_BOX_CLASS}>
              <SchemaTree schema={endpoint.requestSchema} />
            </div>
          </div>
        ) : null}

        {endpoint.responseSchema ? (
          <div>
            <h3 className={OA_SUBHEAD_CLASS}>Response · 200 OK</h3>
            <div className={OA_SCHEMA_BOX_CLASS}>
              <SchemaTree schema={endpoint.responseSchema} />
            </div>
          </div>
        ) : null}
      </div>

      <EndpointPanel endpoint={endpoint} serverOrigin={serverOrigin} apiKey={apiKey} />
    </article>
  )
}

export interface OpenApiPageProps {
  document: OpenApiDocument
  logo?: ReactNode
  hasDocs?: boolean
}

export function OpenApiPage({ document: doc, logo, hasDocs = false }: OpenApiPageProps) {
  const [query, setQuery] = useState('')
  const [methodFilter, setMethodFilter] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(
    doc.serverUrl ? `${doc.serverUrl.replace(/\/+$/, '')}/api` : 'https://your-app.convex.site/api',
  )
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [activeId, setActiveId] = useState(doc.groups[0]?.endpoints[0]?.id ?? '')
  const [copiedAll, setCopiedAll] = useState(false)
  const [copiedBase, setCopiedBase] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const deferredQuery = useDeferredValue(query)

  const serverOrigin = useMemo(
    () => baseUrl.trim().replace(/\/+$/, '').replace(/\/api$/, ''),
    [baseUrl],
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!doc.serverUrl && window.location.origin && window.location.origin !== 'null') {
      setBaseUrl(`${window.location.origin}/api`)
    }
    try {
      const saved = window.sessionStorage.getItem(SESSION_KEY_STORAGE)
      if (saved) setApiKey(saved)
    } catch {
      // Ignore storage restrictions.
    }
  }, [doc.serverUrl])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchRef.current?.focus()
      } else if (event.key === 'Escape') {
        setDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!copiedAll) return
    const timer = window.setTimeout(() => setCopiedAll(false), 1700)
    return () => window.clearTimeout(timer)
  }, [copiedAll])

  useEffect(() => {
    if (!copiedBase) return
    const timer = window.setTimeout(() => setCopiedBase(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedBase])

  const updateApiKey = (next: string) => {
    setApiKey(next)
    try {
      if (next) window.sessionStorage.setItem(SESSION_KEY_STORAGE, next)
      else window.sessionStorage.removeItem(SESSION_KEY_STORAGE)
    } catch {
      // Ignore storage restrictions.
    }
  }

  const filteredGroups = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase()
    return doc.groups
      .map((group) => ({
        ...group,
        endpoints: group.endpoints.filter((ep) => {
          if (methodFilter && ep.method !== methodFilter) return false
          if (!needle) return true
          return (
            ep.path.toLowerCase().includes(needle) ||
            ep.operationId.toLowerCase().includes(needle) ||
            ep.description.toLowerCase().includes(needle) ||
            ep.tag.toLowerCase().includes(needle)
          )
        }),
      }))
      .filter((group) => group.endpoints.length > 0)
  }, [doc.groups, deferredQuery, methodFilter])

  const copyAllMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(formatOpenApiMarkdown(doc.spec, serverOrigin))
      setCopiedAll(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  const copyBaseUrl = async () => {
    try {
      await navigator.clipboard.writeText(baseUrl)
      setCopiedBase(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  const appName = doc.appName || 'App'

  return (
    <div className={KC_PAGE_CLASS} data-testid="openapi-view">
      <ContentTopbar
        appName={appName}
        logo={logo}
        badge="API"
        extraBadges={
          <span className={`${KC_BADGE_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
            OAS {doc.spec.openapi}
          </span>
        }
        onMenuToggle={() => setDrawerOpen((v) => !v)}
        menuLabel="Toggle API navigation"
        actions={
          <>
            {hasDocs ? (
              <a href="/docs" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                Docs
              </a>
            ) : null}
            <a
              href="/openapi.json"
              className={`${KC_BTN_CLASS} ${KC_HIDE_MOBILE_CLASS}`}
              data-testid="openapi-json-link"
            >
              openapi.json
            </a>
            <button
              type="button"
              className={KC_BTN_CLASS}
              onClick={() => void copyAllMarkdown()}
              data-testid="openapi-copy-markdown"
            >
              {copiedAll ? 'Copied Markdown' : 'Copy for LLM'}
            </button>
          </>
        }
      />

      <div className="mx-auto grid min-h-[calc(100dvh-58px)] max-w-[1440px] grid-cols-[268px_minmax(0,1fr)] max-[860px]:grid-cols-[minmax(0,1fr)]">
        {drawerOpen ? (
          <div
            className={KC_DRAWER_BACKDROP_CLASS}
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
        ) : null}

        <aside
          className={`sticky top-[58px] h-[calc(100dvh-58px)] overflow-y-auto border-r border-border bg-background px-3.5 pt-4 pb-8 max-[860px]:fixed max-[860px]:top-[58px] max-[860px]:bottom-0 max-[860px]:left-0 max-[860px]:z-50 max-[860px]:w-[min(300px,85vw)] max-[860px]:shadow-[0_12px_36px_rgba(0,0,0,0.25)] max-[860px]:transition-transform max-[860px]:duration-150 ${
            drawerOpen ? 'max-[860px]:translate-x-0' : 'max-[860px]:-translate-x-full'
          }`}
          aria-label="API endpoints"
        >
          <div className="mb-2.5 flex h-[38px] items-center gap-2 rounded-[10px] border border-border bg-card px-2.5 focus-within:border-foreground">
            <SearchIcon className="shrink-0 text-muted-foreground" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter endpoints…"
              aria-label="Filter API endpoints"
              className="h-full min-w-0 flex-1 border-0 bg-transparent font-sans text-[13.5px] text-foreground outline-none placeholder:text-muted-foreground"
              data-testid="openapi-search"
            />
            <span className={KC_KBD_CLASS}>⌘K</span>
          </div>

          <div className="mb-4 flex flex-wrap gap-[5px]" role="group" aria-label="Filter by HTTP method">
            <button
              type="button"
              className={methodFilter === '' ? OA_PILL_ACTIVE : OA_PILL_INACTIVE}
              onClick={() => setMethodFilter('')}
            >
              All ({doc.totalEndpoints})
            </button>
            {doc.methods.map((method) => (
              <button
                key={method}
                type="button"
                className={methodFilter === method ? OA_PILL_ACTIVE : OA_PILL_INACTIVE}
                onClick={() => setMethodFilter(methodFilter === method ? '' : method)}
              >
                {method}
              </button>
            ))}
          </div>

          <nav aria-label="Endpoint groups">
            {filteredGroups.map((group) => (
              <div key={group.tag} className="mb-[18px]">
                <h2 className="m-0 mb-1.5 px-2 text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
                  {group.label}
                </h2>
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {group.endpoints.map((ep) => (
                    <li key={ep.id}>
                      <a
                        href={`#${ep.id}`}
                        className={`flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-[13px] leading-[1.35] no-underline hover:bg-muted hover:text-foreground ${
                          activeId === ep.id
                            ? 'bg-muted font-semibold text-foreground'
                            : 'text-muted-foreground'
                        }`}
                        onClick={() => {
                          setActiveId(ep.id)
                          setDrawerOpen(false)
                        }}
                      >
                        <span className={methodBadgeClass(ep.method)}>{ep.method}</span>
                        <span className="min-w-0 break-words font-mono text-xs leading-[1.4] wrap-anywhere">
                          {stripApiPrefix(ep.path).replace(new RegExp(`^/${group.tag}/`), '')}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 px-[clamp(20px,3.5vw,48px)] pt-8 pb-[84px]">
          <section className="mb-8 border-b border-border pb-6">
            <div className="mb-2.5 flex flex-wrap gap-2">
              <span className={KC_BADGE_CLASS}>OpenAPI {doc.spec.openapi}</span>
              <span className={KC_BADGE_CLASS}>v{doc.version}</span>
              <span className={KC_BADGE_CLASS}>{doc.totalEndpoints} endpoints</span>
            </div>
            <h1
              className="m-0 text-[clamp(1.8rem,3.4vw,2.4rem)] font-bold leading-[1.1] tracking-[-0.035em]"
              data-testid="openapi-heading"
            >
              {appName} API Reference
            </h1>
            <p className="mt-2 mb-0 max-w-[62ch] text-[15px] text-muted-foreground">
              {doc.description}
            </p>

            <div className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-2.5">
              <div className={OA_META_CARD_CLASS}>
                <label className={OA_META_LABEL_CLASS} htmlFor="oa-base-url">
                  Base URL
                </label>
                <div className="flex min-w-0 items-center gap-1.5">
                  <input
                    id="oa-base-url"
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    aria-label="API Base URL"
                    className={OA_INLINE_INPUT_CLASS}
                  />
                  <button type="button" className={KC_BTN_CLASS} onClick={() => void copyBaseUrl()}>
                    {copiedBase ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              <div className={OA_META_CARD_CLASS}>
                <label className={OA_META_LABEL_CLASS} htmlFor="oa-bearer-key">
                  Authorization · Bearer Token
                </label>
                <div className="flex min-w-0 items-center gap-1.5">
                  <input
                    id="oa-bearer-key"
                    type="password"
                    value={apiKey}
                    onChange={(e) => updateApiKey(e.target.value)}
                    placeholder="mcp_sk_..."
                    autoComplete="off"
                    className={OA_INLINE_INPUT_CLASS}
                  />
                  {apiKey ? (
                    <button
                      type="button"
                      className={KC_BTN_CLASS}
                      onClick={() => updateApiKey('')}
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              <div className={OA_META_CARD_CLASS}>
                <span className={OA_META_LABEL_CLASS}>Spec &amp; LLM Feeds</span>
                <div className="flex flex-wrap gap-1.5">
                  <a href="/openapi.json" className={OA_INLINE_LINK_CLASS}>
                    /openapi.json
                  </a>
                  <a href="/openapi.md" className={OA_INLINE_LINK_CLASS}>
                    /openapi.md
                  </a>
                  <a href="/llms.txt" className={OA_INLINE_LINK_CLASS}>
                    /llms.txt
                  </a>
                </div>
              </div>
            </div>
          </section>

          {filteredGroups.length > 0 ? (
            filteredGroups.map((group) => (
              <section
                key={group.tag}
                className="mb-11"
                aria-labelledby={`tag-${group.tag}`}
              >
                <h2
                  id={`tag-${group.tag}`}
                  className="m-0 mb-4 flex items-center justify-between border-b border-border pb-2 text-lg font-semibold tracking-[-0.025em]"
                >
                  <span>{group.label}</span>
                  <span className="text-xs font-medium tabular-nums text-muted-foreground">
                    {group.endpoints.length}{' '}
                    {group.endpoints.length === 1 ? 'endpoint' : 'endpoints'}
                  </span>
                </h2>
                {group.endpoints.map((ep) => (
                  <EndpointSection
                    key={ep.id}
                    endpoint={ep}
                    serverOrigin={serverOrigin}
                    apiKey={apiKey}
                  />
                ))}
              </section>
            ))
          ) : (
            <section className="flex flex-col items-start gap-2.5 py-12">
              <h2 className="m-0 text-lg font-semibold">No matching endpoints</h2>
              <p className="m-0 text-muted-foreground">
                {doc.totalEndpoints === 0
                  ? 'Expose Convex functions with platforms: true or platforms: { api: true } to populate the OpenAPI spec.'
                  : 'Try clearing your filter or switching HTTP methods.'}
              </p>
              {query || methodFilter ? (
                <button
                  type="button"
                  className={KC_BTN_CLASS}
                  onClick={() => {
                    setQuery('')
                    setMethodFilter('')
                  }}
                >
                  Clear filters
                </button>
              ) : null}
            </section>
          )}
        </main>
      </div>
    </div>
  )
}
