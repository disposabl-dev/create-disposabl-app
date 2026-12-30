import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ContentTopbar,
  DrawerLayout,
  FilterPills,
  KC_BADGE_CLASS,
  KC_BTN_CLASS,
  KC_BTN_PRIMARY_CLASS,
  KC_HIDE_MOBILE_CLASS,
  KC_KBD_CLASS,
  KC_NAV_LINK_CLASS,
  KC_PAGE_CLASS,
  SearchField,
  matchesQuery,
  useCopyFeedback,
  useKeyboardShortcuts,
} from "../content/Topbar.web";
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
  hasSchemaProps,
} from "./helpers";
import type { OpenApiDocument, OpenApiEndpointItem, OpenApiJsonSchema } from "./types";

const SESSION_KEY_STORAGE = "disposabl_openapi_bearer";
const stripApiPrefix = (path: string) => path.replace(/^\/api(?=\/|$)/, "") || "/";
const META_CARD =
  "flex min-w-0 flex-col gap-1.5 rounded-[var(--radius,12px)] border border-border bg-card px-3.5 py-3";
const META_LABEL = "text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase";
const INLINE_INPUT =
  "h-9 min-w-0 flex-1 rounded-lg border border-border bg-muted px-2.5 font-mono text-[12.5px] text-foreground outline-none focus:border-foreground";
const METHOD_COLORS: Record<string, string> = {
  get: "bg-[light-dark(#e9f5ee,#0f261b)] text-[light-dark(#146c43,#34d399)]",
  post: "bg-[light-dark(#eef4ff,#11203a)] text-[light-dark(#1d4ed8,#60a5fa)]",
  put: "bg-[light-dark(#fef6e4,#30220b)] text-[light-dark(#9a4d04,#fbbf24)]",
  patch: "bg-[light-dark(#fef6e4,#30220b)] text-[light-dark(#9a4d04,#fbbf24)]",
  delete: "bg-[light-dark(#fef1f2,#311519)] text-destructive",
};
const methodBadge = (method: string, large = false) =>
  `inline-flex shrink-0 items-center justify-center rounded-md font-mono font-bold tracking-[0.02em] ${large ? "h-6 min-w-[52px] px-2 text-[11.5px]" : "h-5 min-w-[44px] px-1.5 text-[10.5px]"} ${METHOD_COLORS[method.toLowerCase()] ?? "bg-muted text-muted-foreground"}`;

function FieldRow({
  name,
  type,
  required,
  description,
  children,
}: {
  name: string;
  type: string;
  required?: boolean;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-[3px] border-b border-border px-[13px] py-[9px] last:border-b-0">
      <div className="flex flex-wrap items-baseline gap-[7px]">
        <span className="font-mono text-[12.5px] font-semibold text-foreground">{name}</span>
        <span className="font-mono text-xs text-muted-foreground">{type}</span>
        {required && <span className="text-[11px] font-semibold text-destructive">required</span>}
      </div>
      {description && <p className="m-0 text-[13px] text-muted-foreground">{description}</p>}
      {children}
    </div>
  );
}

function SchemaTree({ schema, depth = 0 }: { schema?: OpenApiJsonSchema; depth?: number }) {
  if (!schema || schema.type !== "object" || !hasSchemaProps(schema)) {
    return (
      <div className="px-[13px] py-[9px] font-mono text-[12.5px] text-muted-foreground">
        {formatSchemaType(schema)}
      </div>
    );
  }
  const req = new Set(schema.required ?? []);
  return (
    <div>
      {Object.entries(schema.properties).map(([name, prop]) => {
        const nested =
          depth >= 2
            ? null
            : prop.type === "object" && hasSchemaProps(prop)
              ? prop
              : prop.type === "array" && prop.items?.type === "object" && hasSchemaProps(prop.items)
                ? prop.items
                : null;
        return (
          <FieldRow
            key={name}
            name={name}
            type={formatSchemaType(prop)}
            required={req.has(name)}
            description={prop.description}
          >
            {nested && (
              <div className="mt-1.5 border-l-2 border-border pl-3">
                <SchemaTree schema={nested} depth={depth + 1} />
              </div>
            )}
          </FieldRow>
        );
      })}
    </div>
  );
}

const SchemaBlock = ({ title, children }: { title: string; children: ReactNode }) => (
  <div>
    <h3 className="m-0 mb-1.5 text-[11.5px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
      {title}
    </h3>
    <div className="overflow-hidden rounded-[var(--radius,12px)] border border-border bg-card">
      {children}
    </div>
  </div>
);

function EndpointPanel({
  endpoint,
  serverOrigin,
  apiKey,
}: {
  endpoint: OpenApiEndpointItem;
  serverOrigin: string;
  apiKey: string;
}) {
  const [tab, setTab] = useState<"curl" | "ts" | "python" | "response" | "try">("curl");
  const [copied, copy] = useCopyFeedback(1600);
  const [payloadText, setPayloadText] = useState(() =>
    JSON.stringify(buildExampleInput(endpoint), null, 2),
  );
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ status: number; durationMs: number; body: string } | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const exampleResponse = useMemo(
    () =>
      endpoint.responseSchema
        ? JSON.stringify(buildExampleValue(endpoint.responseSchema, 0), null, 2)
        : null,
    [endpoint.responseSchema],
  );
  const snippet = useMemo(
    () =>
      tab === "ts"
        ? buildFetchSnippet(endpoint, serverOrigin)
        : tab === "python"
          ? buildPythonSnippet(endpoint, serverOrigin)
          : tab === "response"
            ? (exampleResponse ?? "{}")
            : buildCurlSnippet(endpoint, serverOrigin),
    [tab, endpoint, serverOrigin, exampleResponse],
  );

  const runRequest = async () => {
    setErrorMsg(null);
    setSending(true);
    const started = performance.now();
    try {
      let parsed: Record<string, unknown> = {};
      if (payloadText.trim()) {
        const raw: unknown = JSON.parse(payloadText.trim());
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
          throw new Error("Arguments must be a JSON object.");
        parsed = raw as Record<string, unknown>;
      }
      const headers: Record<string, string> = apiKey.trim()
        ? { Authorization: `Bearer ${apiKey.trim()}` }
        : {};
      const origin =
        typeof window !== "undefined" && serverOrigin === window.location.origin
          ? ""
          : serverOrigin;
      const url =
        endpoint.method === "GET"
          ? formatQueryUrl(endpoint.path, parsed, origin)
          : `${origin}${endpoint.path}`;
      const init: RequestInit = { method: endpoint.method, headers };
      if (endpoint.method !== "GET") {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(parsed);
      }
      const res = await fetch(url, init),
        text = await res.text();
      let body = text;
      try {
        body = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* raw text */
      }
      setResult({
        status: res.status,
        durationMs: Math.round(performance.now() - started),
        body: body || "(empty response)",
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Request failed");
    } finally {
      setSending(false);
    }
  };

  const tabs = [
    ["curl", "cURL"],
    ["ts", "TS"],
    ["python", "Python"],
    ...(exampleResponse ? ([["response", "Response"]] as const) : []),
    ["try", "Try it"],
  ] as const;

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
              className={`h-8 cursor-pointer rounded-[7px] border-0 px-[9px] font-sans text-xs hover:bg-muted hover:text-foreground ${tab === id ? "bg-muted font-semibold text-foreground" : "bg-transparent font-medium text-muted-foreground"}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {tab !== "try" && (
          <button type="button" className={KC_BTN_CLASS} onClick={() => void copy(snippet)}>
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      {tab !== "try" ? (
        <pre className="m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.55] text-foreground">
          <code>{snippet}</code>
        </pre>
      ) : (
        <div className="flex flex-col gap-2.5 p-[13px]">
          <label className={META_LABEL} htmlFor={`try-${endpoint.id}`}>
            {endpoint.method === "GET" ? "Query arguments (JSON)" : "Request body (JSON)"}
          </label>
          <textarea
            id={`try-${endpoint.id}`}
            className="min-h-[104px] w-full resize-y rounded-[10px] border border-border bg-card px-3 py-2.5 font-mono text-[12.5px] leading-normal text-foreground outline-none focus:border-foreground"
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            autoCapitalize="none"
            spellCheck={false}
          />
          <div className="flex items-center justify-between gap-2.5">
            <span className={META_LABEL}>
              {apiKey.trim() ? "Bearer key set" : "Set Bearer token above"}
            </span>
            <button
              type="button"
              className={KC_BTN_PRIMARY_CLASS}
              disabled={sending}
              onClick={() => void runRequest()}
            >
              {sending ? "Sending…" : `Send ${endpoint.method}`}
            </button>
          </div>
          {errorMsg && (
            <div className="flex items-center gap-2 font-mono text-xs font-bold tabular-nums text-destructive">
              {errorMsg}
            </div>
          )}
          {result && (
            <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
              <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                <span
                  className={
                    result.status >= 200 && result.status < 300
                      ? "font-bold text-[light-dark(#146c43,#34d399)]"
                      : "font-bold text-destructive"
                  }
                >
                  HTTP {result.status}
                </span>
                <span className={META_LABEL}>{result.durationMs} ms</span>
              </div>
              <pre className="m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.55] text-foreground">
                <code>{result.body}</code>
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function EndpointSection({
  endpoint,
  serverOrigin,
  apiKey,
}: {
  endpoint: OpenApiEndpointItem;
  serverOrigin: string;
  apiKey: string;
}) {
  const [copiedMd, copyMd] = useCopyFeedback(1600);
  return (
    <article
      id={endpoint.id}
      className="grid scroll-mt-[76px] grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] gap-6 border-b border-border py-6 last:border-b-0 max-[1120px]:grid-cols-[minmax(0,1fr)] max-[1120px]:gap-4"
      data-testid={`openapi-endpoint-${endpoint.operationId}`}
    >
      <div className="flex min-w-0 flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className={methodBadge(endpoint.method, true)}>{endpoint.method}</span>
            <a
              href={`#${endpoint.id}`}
              className="inline-flex min-h-8 items-center break-words font-mono text-[14.5px] font-semibold text-foreground no-underline hover:underline hover:underline-offset-[3px]"
            >
              {stripApiPrefix(endpoint.path)}
            </a>
            {endpoint.destructive && (
              <span className="inline-flex h-[22px] items-center rounded-md bg-[light-dark(#fef1f2,#311519)] px-2 font-mono text-[11.5px] font-semibold text-destructive">
                destructive
              </span>
            )}
          </div>
          <button
            type="button"
            className={KC_BTN_CLASS}
            onClick={() => void copyMd(formatEndpointMarkdown(endpoint, serverOrigin))}
          >
            {copiedMd ? "Copied" : "Copy MD"}
          </button>
        </div>
        {endpoint.description && (
          <p className="m-0 text-sm text-muted-foreground">{endpoint.description}</p>
        )}
        <div className="flex flex-wrap gap-1.5">
          <span className="inline-flex h-[22px] items-center rounded-md bg-muted px-2 font-mono text-[11.5px] text-muted-foreground">
            scope: {endpoint.scope}
          </span>
          {endpoint.kind && (
            <span className="inline-flex h-[22px] items-center rounded-md bg-muted px-2 font-mono text-[11.5px] text-muted-foreground">
              {endpoint.kind}
            </span>
          )}
        </div>
        {endpoint.parameters.length > 0 && (
          <SchemaBlock title="Query Parameters">
            {endpoint.parameters.map((p) => (
              <FieldRow
                key={p.name}
                name={p.name}
                type={formatSchemaType(p.schema)}
                required={p.required}
                description={p.description}
              />
            ))}
          </SchemaBlock>
        )}
        {hasSchemaProps(endpoint.requestSchema) && (
          <SchemaBlock title="Body · application/json">
            <SchemaTree schema={endpoint.requestSchema} />
          </SchemaBlock>
        )}
        {endpoint.responseSchema && (
          <SchemaBlock title="Response · 200 OK">
            <SchemaTree schema={endpoint.responseSchema} />
          </SchemaBlock>
        )}
      </div>
      <EndpointPanel endpoint={endpoint} serverOrigin={serverOrigin} apiKey={apiKey} />
    </article>
  );
}

export interface OpenApiPageProps {
  document: OpenApiDocument;
  logo?: ReactNode;
  hasDocs?: boolean;
}

export function OpenApiPage({ document: doc, logo, hasDocs = false }: OpenApiPageProps) {
  const [query, setQuery] = useState(""),
    [methodFilter, setMethodFilter] = useState(""),
    [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(
    doc.serverUrl ? `${doc.serverUrl.replace(/\/+$/, "")}/api` : "https://your-app.convex.site/api",
  );
  const [drawerOpen, setDrawerOpen] = useState(false),
    [activeId, setActiveId] = useState(doc.groups[0]?.endpoints[0]?.id ?? "");
  const [copiedAll, copyAll] = useCopyFeedback(1700),
    [copiedBase, copyBase] = useCopyFeedback(1500);
  const searchRef = useRef<HTMLInputElement>(null),
    deferredQuery = useDeferredValue(query);
  const serverOrigin = useMemo(
    () =>
      baseUrl
        .trim()
        .replace(/\/+$/, "")
        .replace(/\/api$/, ""),
    [baseUrl],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!doc.serverUrl && window.location.origin && window.location.origin !== "null")
      setBaseUrl(`${window.location.origin}/api`);
    try {
      const saved = window.sessionStorage.getItem(SESSION_KEY_STORAGE);
      if (saved) setApiKey(saved);
    } catch {
      /* ignore */
    }
  }, [doc.serverUrl]);
  useKeyboardShortcuts({
    onCmdK: () => searchRef.current?.focus(),
    onEscape: () => setDrawerOpen(false),
  });

  const updateApiKey = (next: string) => {
    setApiKey(next);
    try {
      next
        ? window.sessionStorage.setItem(SESSION_KEY_STORAGE, next)
        : window.sessionStorage.removeItem(SESSION_KEY_STORAGE);
    } catch {
      /* ignore */
    }
  };
  const filteredGroups = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return doc.groups
      .map((g) => ({
        ...g,
        endpoints: g.endpoints.filter(
          (ep) =>
            (!methodFilter || ep.method === methodFilter) &&
            matchesQuery(q, [ep.path, ep.operationId, ep.description, ep.tag]),
        ),
      }))
      .filter((g) => g.endpoints.length > 0);
  }, [doc.groups, deferredQuery, methodFilter]);

  const appName = doc.appName || "App";
  const methodPills = [
    {
      key: "all",
      label: `All (${doc.totalEndpoints})`,
      active: !methodFilter,
      onClick: () => setMethodFilter(""),
    },
    ...doc.methods.map((m) => ({
      key: m,
      label: m,
      active: methodFilter === m,
      onClick: () => setMethodFilter(methodFilter === m ? "" : m),
    })),
  ];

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
            {hasDocs && (
              <a href="/docs" className={`${KC_NAV_LINK_CLASS} ${KC_HIDE_MOBILE_CLASS}`}>
                Docs
              </a>
            )}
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
              onClick={() => void copyAll(formatOpenApiMarkdown(doc.spec, serverOrigin))}
              data-testid="openapi-copy-markdown"
            >
              {copiedAll ? "Copied Markdown" : "Copy for LLM"}
            </button>
          </>
        }
      />
      <DrawerLayout
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        gridClass="grid-cols-[268px_minmax(0,1fr)] max-[860px]:grid-cols-[minmax(0,1fr)]"
        asideClass="pt-4"
        asideLabel="API endpoints"
        aside={
          <>
            <SearchField
              value={query}
              onChange={setQuery}
              placeholder="Filter endpoints…"
              ariaLabel="Filter API endpoints"
              inputRef={searchRef}
              suffix={<span className={KC_KBD_CLASS}>⌘K</span>}
              className="mb-2.5 flex h-[38px] items-center gap-2 rounded-[10px] border border-border bg-card px-2.5 focus-within:border-foreground"
              testId="openapi-search"
            />
            <FilterPills
              items={methodPills}
              ariaLabel="Filter by HTTP method"
              className="mb-4 flex flex-wrap gap-[5px]"
            />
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
                          className={`flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-[13px] leading-[1.35] no-underline hover:bg-muted hover:text-foreground ${activeId === ep.id ? "bg-muted font-semibold text-foreground" : "text-muted-foreground"}`}
                          onClick={() => {
                            setActiveId(ep.id);
                            setDrawerOpen(false);
                          }}
                        >
                          <span className={methodBadge(ep.method)}>{ep.method}</span>
                          <span className="min-w-0 break-words font-mono text-xs leading-[1.4] wrap-anywhere">
                            {stripApiPrefix(ep.path).replace(new RegExp(`^/${group.tag}/`), "")}
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          </>
        }
      >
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
              <div className={META_CARD}>
                <label className={META_LABEL} htmlFor="oa-base-url">
                  Base URL
                </label>
                <div className="flex min-w-0 items-center gap-1.5">
                  <input
                    id="oa-base-url"
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    aria-label="API Base URL"
                    className={INLINE_INPUT}
                  />
                  <button
                    type="button"
                    className={KC_BTN_CLASS}
                    onClick={() => void copyBase(baseUrl)}
                  >
                    {copiedBase ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
              <div className={META_CARD}>
                <label className={META_LABEL} htmlFor="oa-bearer-key">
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
                    className={INLINE_INPUT}
                  />
                  {apiKey && (
                    <button type="button" className={KC_BTN_CLASS} onClick={() => updateApiKey("")}>
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <div className={META_CARD}>
                <span className={META_LABEL}>Spec &amp; LLM Feeds</span>
                <div className="flex flex-wrap gap-1.5">
                  {["/openapi.json", "/openapi.md", "/llms.txt"].map((href) => (
                    <a
                      key={href}
                      href={href}
                      className="inline-flex min-h-8 items-center rounded-lg border border-border bg-muted px-2.5 font-mono text-xs text-foreground no-underline hover:border-input"
                    >
                      {href}
                    </a>
                  ))}
                </div>
              </div>
            </div>
          </section>
          {filteredGroups.length > 0 ? (
            filteredGroups.map((group) => (
              <section key={group.tag} className="mb-11" aria-labelledby={`tag-${group.tag}`}>
                <h2
                  id={`tag-${group.tag}`}
                  className="m-0 mb-4 flex items-center justify-between border-b border-border pb-2 text-lg font-semibold tracking-[-0.025em]"
                >
                  <span>{group.label}</span>
                  <span className="text-xs font-medium tabular-nums text-muted-foreground">
                    {group.endpoints.length}{" "}
                    {group.endpoints.length === 1 ? "endpoint" : "endpoints"}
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
                  ? "Expose Convex functions with platforms: true or platforms: { api: true } to populate the OpenAPI spec."
                  : "Try clearing your filter or switching HTTP methods."}
              </p>
              {(query || methodFilter) && (
                <button
                  type="button"
                  className={KC_BTN_CLASS}
                  onClick={() => {
                    setQuery("");
                    setMethodFilter("");
                  }}
                >
                  Clear filters
                </button>
              )}
            </section>
          )}
        </main>
      </DrawerLayout>
    </div>
  );
}
