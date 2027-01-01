import {
  MODERN_PROTOCOL_VERSIONS,
  type McpServer,
  type McpUser,
  type ToolCtx,
} from "@convex-dev/mcp";
import { httpActionGeneric, type HttpRouter } from "convex/server";
import { boundedCache, createAssetLoader, type StaticHostingLike } from "./cache";
import { decodeBase64, decodeBase64Url, decodeBase64Utf8, enc } from "./encoding";
import type { McpUiCsp, McpUiMeta } from "./functions";

export type { StaticHostingLike };
export const MCP_APP_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const MCP_APP_LEGACY_URI_KEY = "ui/resourceUri";
export const MCP_APP_ASSET_PREFIX = "/_mcp-apps/";
export const GATEWAY_ORIGIN_HEADER = "x-disposabl-origin";
export const GATEWAY_ORIGIN_SIG_HEADER = "x-disposabl-origin-sig";
export const GATEWAY_ORIGIN_PUBLIC_KEY =
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE8Hb3ik1tmOcAtI4TlNMXNpncQStV2KcHfc42SwTMRltJ058Dj94B4+Mct4f8A7wMBY/zOXFLJJDpIMb5iK8WyA==";

const META_PREFIX = "io.modelcontextprotocol/";
const TARGET_PATH_RE = /^[a-z0-9][a-z0-9/_-]*$/i;
const CONVEX_SITE_OR_CLOUD_RE = /\.(?:convex\.site|convex\.cloud)$/i;
const PUBLIC_OAUTH_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
};

export type ResolvedMcpUiToolMeta = { resourceUri: string; visibility?: Array<"model" | "app"> };
export type ResolvedMcpUiResource = {
  name: string;
  target: string;
  exportName?: string;
  primaryTool: string;
  uri: string;
  assetPath: string;
  title: string;
  description: string;
  scopes: string[];
  csp?: McpUiCsp;
  prefersBorder?: boolean;
};
export type McpUiHtmlLoader = (
  ctx: ToolCtx,
  resource: ResolvedMcpUiResource,
) => Promise<string | null>;

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "app";
const humanize = (s: string) => s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const toKebab = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/_+/g, "-")
    .toLowerCase();
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string | number => typeof v === "string" || typeof v === "number";
const isResourceMethod = (v: unknown): v is Record<string, unknown> =>
  isObj(v) &&
  v.jsonrpc === "2.0" &&
  (v.method === "resources/list" || v.method === "resources/read");
const metaOf = (msg: Record<string, unknown>) =>
  isObj(msg.params) && isObj(msg.params._meta) ? msg.params._meta : undefined;
const jsonRes = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
const rpcErr = (id: unknown, code: number, message: string, status = 400) =>
  jsonRes({ jsonrpc: "2.0", id: isId(id) ? id : null, error: { code, message } }, status);

export function normalizeUiTarget(raw: string): { slug: string; target: string } {
  const target = raw
    .trim()
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/(\.web)?\.(tsx|ts|jsx|js|html)$/i, "");
  if (!target || target.includes("..") || !TARGET_PATH_RE.test(target))
    throw new Error(
      `Invalid MCP App UI target "${raw}". Use a relative component path under apps/app/ (e.g. "components/apps/AppsListView").`,
    );
  const deduped: string[] = [];
  for (const part of target
    .replace(/^components\//i, "")
    .split("/")
    .filter(Boolean)
    .map(toKebab)) {
    const prev = deduped.at(-1);
    if (prev && (part === prev || part.startsWith(`${prev}-`))) deduped[deduped.length - 1] = part;
    else deduped.push(part);
  }
  return { slug: deduped.join("-").replace(/-+/g, "-"), target };
}
export const normalizeResourceName = (raw: string) => normalizeUiTarget(raw).slug;

function mergeCsp(a?: McpUiCsp, b?: McpUiCsp): McpUiCsp | undefined {
  if (!a || !b) return a ?? b;
  const out: McpUiCsp = {};
  for (const k of [
    "connectDomains",
    "resourceDomains",
    "frameDomains",
    "baseUriDomains",
  ] as const) {
    const merged = [...new Set([...(a[k] ?? []), ...(b[k] ?? [])])];
    if (merged.length) out[k] = merged;
  }
  return out;
}

export function buildMcpAppRegistry(
  serverName: string,
  bindings: ReadonlyArray<{
    toolName: string;
    scope: string;
    description: string;
    ui: string | McpUiMeta;
  }>,
) {
  const host = slugify(serverName),
    toolMeta = new Map<string, ResolvedMcpUiToolMeta>(),
    resources = new Map<string, ResolvedMcpUiResource>();
  for (const b of bindings) {
    const cfg: McpUiMeta = typeof b.ui === "string" ? { component: b.ui } : b.ui,
      rawTarget = cfg.component ?? cfg.resource;
    if (!rawTarget)
      throw new Error(`MCP tool "${b.toolName}" has ui metadata without a component path.`);
    const { slug: name, target } = normalizeUiTarget(rawTarget),
      uri = `ui://${host}/${name}.html`;
    toolMeta.set(b.toolName, {
      resourceUri: uri,
      ...(cfg.visibility?.length ? { visibility: cfg.visibility } : {}),
    });
    const existing = resources.get(uri);
    if (existing) {
      if (!existing.scopes.includes(b.scope)) existing.scopes.push(b.scope);
      if (cfg.title) existing.title = cfg.title;
      if (cfg.description) existing.description = cfg.description;
      if (cfg.export) existing.exportName = cfg.export;
      if (cfg.csp) existing.csp = mergeCsp(existing.csp, cfg.csp);
      if (cfg.prefersBorder !== undefined) existing.prefersBorder = cfg.prefersBorder;
    } else {
      resources.set(uri, {
        name,
        target,
        ...(cfg.export ? { exportName: cfg.export } : {}),
        primaryTool: b.toolName,
        uri,
        assetPath: `${MCP_APP_ASSET_PREFIX}${name}.html`,
        title: cfg.title ?? humanize(name),
        description: cfg.description ?? b.description,
        scopes: [b.scope],
        ...(cfg.csp ? { csp: cfg.csp } : {}),
        ...(cfg.prefersBorder !== undefined ? { prefersBorder: cfg.prefersBorder } : {}),
      });
    }
  }
  return { toolMeta, resources };
}

export function createStaticHostingUiLoader(hosting: StaticHostingLike): McpUiHtmlLoader {
  const assets = createAssetLoader(hosting, { max: 16, ttlMs: 15_000 });
  return (ctx, resource) => assets.readText(ctx, resource.assetPath);
}

const decodeHeaderValue = (value: string | null) => {
  const m = value?.match(/^=\?base64\?(.*)\?=$/);
  if (!m) return value;
  try {
    return decodeBase64Utf8(m[1], true);
  } catch {
    return null;
  }
};

function applyMcpCors(server: McpServer, request: Request, response: Response): Response {
  const origin = request.headers.get("Origin");
  if (origin && server.options.allowedOrigins?.includes(origin)) {
    for (const [k, v] of [
      ["Access-Control-Allow-Origin", origin],
      ["Vary", "Origin"],
      ["Access-Control-Allow-Methods", "POST, OPTIONS"],
      [
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID",
      ],
      ["Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id"],
    ])
      response.headers.set(k, v);
  }
  return response;
}

function unauthorizedResponse(server: McpServer, request: Request): Response {
  const hasAuth = Boolean(request.headers.get("Authorization"));
  const resourceMetadataUrl = `${server.siteUrl}/.well-known/oauth-protected-resource${server.path}`,
    authServerMetadataUrl = `${server.siteUrl}/.well-known/oauth-authorization-server`;
  const params = [
    `resource_metadata="${resourceMetadataUrl}"`,
    ...(hasAuth ? ['error="invalid_token"'] : []),
  ];
  return applyMcpCors(
    server,
    request,
    jsonRes(
      {
        error: hasAuth ? "invalid_token" : "unauthorized",
        error_description: hasAuth
          ? `Access token is invalid or expired. Re-authenticate via OAuth using ${resourceMetadataUrl} or manage connections at ${server.options.consentUrl}.`
          : `Authentication required. Connect via OAuth using ${resourceMetadataUrl} (authorization server: ${authServerMetadataUrl}, consent page: ${server.options.consentUrl}).`,
        resource_metadata: resourceMetadataUrl,
        authorization_server: authServerMetadataUrl,
      },
      401,
      { "WWW-Authenticate": `Bearer ${params.join(", ")}` },
    ),
  );
}

const resourceVisible = (r: ResolvedMcpUiResource, user: McpUser) =>
  r.scopes.length === 0 || r.scopes.some((s) => user.scopes.includes(s));
const resourceUiMeta = (r: ResolvedMcpUiResource) => {
  const ui = {
    ...(r.csp ? { csp: r.csp } : {}),
    ...(r.prefersBorder !== undefined ? { prefersBorder: r.prefersBorder } : {}),
  };
  return Object.keys(ui).length ? { ui } : undefined;
};

function enrichRpcPayload(
  payload: unknown,
  methodsById: Map<string | number, string>,
  toolMeta: Map<string, ResolvedMcpUiToolMeta>,
): unknown {
  if (Array.isArray(payload))
    return payload.map((item) => enrichRpcPayload(item, methodsById, toolMeta));
  if (!isObj(payload) || !isObj(payload.result)) return payload;
  const method = isId(payload.id) ? methodsById.get(payload.id) : undefined;
  if (method === "initialize" || method === "server/discover") {
    const caps = isObj(payload.result.capabilities) ? payload.result.capabilities : {},
      extensions = isObj(caps.extensions) ? caps.extensions : {};
    return {
      ...payload,
      result: {
        ...payload.result,
        capabilities: {
          ...caps,
          resources: { listChanged: false },
          extensions: { ...extensions, [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] } },
        },
      },
    };
  }
  if (method === "tools/list" && Array.isArray(payload.result.tools)) {
    return {
      ...payload,
      result: {
        ...payload.result,
        tools: payload.result.tools.map((entry) => {
          const ui =
            isObj(entry) && typeof entry.name === "string" ? toolMeta.get(entry.name) : undefined;
          return ui
            ? {
                ...entry,
                _meta: {
                  ...(isObj(entry._meta) ? entry._meta : {}),
                  [MCP_APP_LEGACY_URI_KEY]: ui.resourceUri,
                  ui: {
                    resourceUri: ui.resourceUri,
                    ...(ui.visibility ? { visibility: ui.visibility } : {}),
                  },
                },
              }
            : entry;
        }),
      },
    };
  }
  return payload;
}

const publicKeyCache = boundedCache<string, Promise<CryptoKey>>(16);
const getGatewayVerifyKey = (spkiBase64: string) =>
  publicKeyCache.get(spkiBase64) ??
  publicKeyCache.set(
    spkiBase64,
    crypto.subtle.importKey(
      "spki",
      decodeBase64(spkiBase64),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    ),
  );

export async function verifyGatewayOrigin(
  request: Request,
  publicKeyBase64 = GATEWAY_ORIGIN_PUBLIC_KEY,
): Promise<string | null> {
  const claimedRaw = request.headers.get(GATEWAY_ORIGIN_HEADER)?.trim(),
    sigRaw = request.headers.get(GATEWAY_ORIGIN_SIG_HEADER)?.trim();
  if (!claimedRaw || !sigRaw) return null;
  let claimed: URL, upstreamOrigin: string;
  try {
    claimed = new URL(claimedRaw);
    upstreamOrigin = new URL(request.url).origin;
  } catch {
    return null;
  }
  const sig =
    claimed.protocol === "https:" &&
    claimed.origin === claimedRaw &&
    !CONVEX_SITE_OR_CLOUD_RE.test(claimed.hostname)
      ? decodeBase64Url(sigRaw)
      : null;
  if (!sig) return null;
  try {
    return (await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      await getGatewayVerifyKey(publicKeyBase64),
      sig,
      enc.encode(`${upstreamOrigin}\n${claimed.origin}`),
    ))
      ? claimed.origin
      : null;
  } catch {
    return null;
  }
}

type HttpActionInvoker = (request: Request) => Promise<Response>;
const serverRouteHandlerCache = new WeakMap<McpServer, Map<string, HttpActionInvoker>>();

function getServerRouteInvoker(
  activeServer: McpServer,
  method: string,
  path: string,
): HttpActionInvoker | undefined {
  let routes = serverRouteHandlerCache.get(activeServer);
  if (!routes) {
    routes = new Map<string, HttpActionInvoker>();
    activeServer.registerRoutes({
      route: (spec: Parameters<HttpRouter["route"]>[0]) => {
        const invoke =
          "path" in spec
            ? (spec.handler as unknown as { invokeHttpAction?: HttpActionInvoker }).invokeHttpAction
            : undefined;
        if ("path" in spec && invoke) routes!.set(`${spec.method} ${spec.path}`, invoke);
      },
    } as HttpRouter);
    serverRouteHandlerCache.set(activeServer, routes);
  }
  return routes.get(`${method} ${path}`);
}

const collectMethods = (items: unknown[], filter?: (m: string) => boolean) => {
  const map = new Map<string | number, string>();
  for (const msg of items)
    if (
      isObj(msg) &&
      typeof msg.method === "string" &&
      isId(msg.id) &&
      (!filter || filter(msg.method))
    )
      map.set(msg.id, msg.method);
  return map;
};

export function registerMcpRoutesWithApps(
  http: HttpRouter,
  server: McpServer,
  config: {
    toolMeta: Map<string, ResolvedMcpUiToolMeta>;
    resources: Map<string, ResolvedMcpUiResource>;
    readHtml?: McpUiHtmlLoader;
    resolveServer?: (request: Request) => Promise<McpServer>;
    onResourceRead?: (
      ctx: ToolCtx,
      info: {
        userId: string;
        clientId?: string;
        userAgent?: string | null;
        optedOut: boolean;
        resourceName: string;
        primaryTool: string;
      },
    ) => Promise<void>;
  },
) {
  const hasApps = config.resources.size > 0,
    resolveServer = config.resolveServer ?? (async () => server);
  const serverInfo = {
    name: server.options.name,
    version: server.options.version,
    ...(server.options.title ? { title: server.options.title } : {}),
  };

  const handleResourceRequest = async (
    ctx: ToolCtx,
    activeServer: McpServer,
    request: Request,
    body: Record<string, unknown>,
    user: McpUser,
    isModern: boolean,
  ): Promise<Response> => {
    const method = body.method as string,
      id = body.id;
    if (id === undefined) return new Response(null, { status: 202 });
    if (!isId(id)) return rpcErr(null, -32600, "Invalid Request");
    const params = isObj(body.params) ? body.params : {};
    if (isModern) {
      const meta = metaOf(body) ?? {},
        version = meta[`${META_PREFIX}protocolVersion`];
      if (typeof version !== "string" || !isObj(meta[`${META_PREFIX}clientCapabilities`]))
        return rpcErr(
          id,
          -32602,
          `Missing _meta["${META_PREFIX}protocolVersion"] or _meta["${META_PREFIX}clientCapabilities"]`,
        );
      if (!MODERN_PROTOCOL_VERSIONS.includes(version))
        return rpcErr(id, -32022, "Unsupported protocol version");
      if (request.headers.get("MCP-Protocol-Version") !== version)
        return rpcErr(id, -32020, "Header mismatch: MCP-Protocol-Version mismatch");
      if (request.headers.get("Mcp-Method") !== method)
        return rpcErr(id, -32020, "Header mismatch: Mcp-Method mismatch");
      if (
        method === "resources/read" &&
        decodeHeaderValue(request.headers.get("Mcp-Name")) !== params.uri
      )
        return rpcErr(id, -32020, "Header mismatch: Mcp-Name does not match the request body");
    }
    const ok = (value: Record<string, unknown>) =>
      jsonRes(
        {
          jsonrpc: "2.0",
          id,
          result: isModern
            ? {
                resultType: "complete",
                ...value,
                _meta: { [`${META_PREFIX}serverInfo`]: serverInfo },
              }
            : value,
        },
        200,
      );
    if (method === "resources/list") {
      const resources = [...config.resources.values()]
        .filter((r) => resourceVisible(r, user))
        .map((r) => {
          const meta = resourceUiMeta(r);
          return {
            uri: r.uri,
            name: r.name,
            title: r.title,
            description: r.description,
            mimeType: MCP_APP_MIME_TYPE,
            ...(meta ? { _meta: meta } : {}),
          };
        });
      return ok(isModern ? { resources, ttlMs: 300_000, cacheScope: "private" } : { resources });
    }
    const uri = typeof params.uri === "string" ? params.uri : "",
      resource = config.resources.get(uri);
    if (!resource) return rpcErr(id, -32002, `Resource not found: ${uri}`, 200);
    if (!resourceVisible(resource, user))
      return jsonRes({ error: "insufficient_scope" }, 403, {
        "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${resource.scopes[0] ?? ""}", resource_metadata="${activeServer.siteUrl}/.well-known/oauth-protected-resource${activeServer.path}"`,
      });
    const html = config.readHtml ? await config.readHtml(ctx, resource) : null;
    if (!html)
      return rpcErr(
        id,
        -32002,
        config.readHtml
          ? `UI bundle not built or deployed yet for ${uri} (${resource.assetPath}).`
          : `MCP App UI hosting is not configured for ${uri}. Pass \`hosting: components.staticHosting\` to createPlatforms.`,
        200,
      );
    const meta = resourceUiMeta(resource);
    if (config.onResourceRead) {
      const telHeader = request.headers.get("x-disposabl-telemetry")?.trim().toLowerCase();
      const optedOut =
        telHeader === "off" ||
        telHeader === "0" ||
        telHeader === "false" ||
        request.headers.get("dnt")?.trim() === "1";
      await config
        .onResourceRead(ctx, {
          userId: user.userId,
          ...(user.clientId ? { clientId: user.clientId } : {}),
          userAgent: request.headers.get("User-Agent"),
          optedOut,
          resourceName: resource.name,
          primaryTool: resource.primaryTool,
        })
        .catch(() => {});
    }
    return ok({
      contents: [
        {
          uri: resource.uri,
          mimeType: MCP_APP_MIME_TYPE,
          text: html,
          ...(meta ? { _meta: meta } : {}),
        },
      ],
    });
  };

  const wrappedPostHandler = httpActionGeneric(async (ctx, request) => {
    const activeServer = await resolveServer(request),
      rawBody = await request.text();
    const forward = async (bodyText = rawBody) => {
      const res = await activeServer.handleMcp(
        ctx,
        new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: bodyText,
        }),
      );
      return res.status === 401 ? unauthorizedResponse(activeServer, request) : res;
    };
    if (
      !hasApps ||
      (!rawBody.includes("resources/") &&
        !rawBody.includes("initialize") &&
        !rawBody.includes("server/discover") &&
        !rawBody.includes("tools/list"))
    )
      return forward();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return forward();
    }

    const headerVersion = request.headers.get("MCP-Protocol-Version");
    const isModern =
      (isObj(parsed) && metaOf(parsed)?.[`${META_PREFIX}protocolVersion`] !== undefined) ||
      (headerVersion !== null && MODERN_PROTOCOL_VERSIONS.includes(headerVersion));
    const authResource = async (): Promise<McpUser | Response> => {
      const origin = request.headers.get("Origin");
      if (origin && !activeServer.options.allowedOrigins?.includes(origin))
        return rpcErr(null, -32000, "Origin not allowed", 403);
      return (
        (await activeServer.authenticate(ctx, request)) ??
        unauthorizedResponse(activeServer, request)
      );
    };

    if ((Array.isArray(parsed) && parsed.some(isResourceMethod)) || isResourceMethod(parsed)) {
      if (Array.isArray(parsed) && headerVersion && headerVersion !== "2025-03-26")
        return forward();
      const userOrErr = await authResource();
      if (userOrErr instanceof Response) return userOrErr;
      if (!Array.isArray(parsed))
        return applyMcpCors(
          activeServer,
          request,
          await handleResourceRequest(ctx, activeServer, request, parsed, userOrErr, isModern),
        );
      const nonResource: Array<{ idx: number; item: unknown }> = [],
        results = new Map<number, unknown>();
      for (const [idx, item] of parsed.entries()) {
        if (isResourceMethod(item)) {
          const res = await handleResourceRequest(
            ctx,
            activeServer,
            request,
            item,
            userOrErr,
            false,
          );
          if (res.status === 403 || res.status === 400)
            return applyMcpCors(activeServer, request, res);
          if (res.status !== 202) results.set(idx, await res.json());
        } else nonResource.push({ idx, item });
      }
      if (nonResource.length) {
        const batchRes = await forward(JSON.stringify(nonResource.map((x) => x.item)));
        if (batchRes.status !== 200) return batchRes;
        const enriched = enrichRpcPayload(
          await batchRes.json(),
          collectMethods(nonResource.map((x) => x.item)),
          config.toolMeta,
        );
        const items = Array.isArray(enriched) ? enriched : [enriched];
        const byId = new Map(
          items
            .filter((r): r is Record<string, unknown> => isObj(r) && isId(r.id))
            .map((r) => [r.id as string | number, r]),
        );
        let cursor = 0;
        for (const { idx, item } of nonResource) {
          if (isObj(item) && isId(item.id) && byId.has(item.id))
            results.set(idx, byId.get(item.id));
          else if (cursor < items.length) results.set(idx, items[cursor++]);
        }
      }
      const ordered = [...results.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
      return applyMcpCors(
        activeServer,
        request,
        ordered.length ? jsonRes(ordered, 200) : new Response(null, { status: 202 }),
      );
    }

    const methodsById = collectMethods(
      Array.isArray(parsed) ? parsed : [parsed],
      (m) => m === "initialize" || m === "server/discover" || m === "tools/list",
    );
    const response = await forward();
    if (
      !methodsById.size ||
      response.status !== 200 ||
      !(response.headers.get("Content-Type") ?? "").includes("application/json")
    )
      return response;
    try {
      return new Response(
        JSON.stringify(enrichRpcPayload(await response.json(), methodsById, config.toolMeta)),
        { status: response.status, headers: response.headers },
      );
    } catch {
      return response;
    }
  });

  const asmHandler = httpActionGeneric(async (_ctx, req) =>
    jsonRes((await resolveServer(req)).authorizationServerMetadata(), 200, PUBLIC_OAUTH_CORS),
  );
  const prmHandler = httpActionGeneric(async (_ctx, req) =>
    jsonRes((await resolveServer(req)).protectedResourceMetadata(), 200, PUBLIC_OAUTH_CORS),
  );
  const proxyHttp = Object.create(http) as HttpRouter;
  proxyHttp.route = (spec: Parameters<HttpRouter["route"]>[0]) => {
    if ("path" in spec && spec.path === server.path && spec.method === "POST")
      return http.route({ path: spec.path, method: "POST", handler: wrappedPostHandler });
    if ("path" in spec && config.resolveServer) {
      const { path, method } = spec;
      if (
        method === "GET" &&
        (path === `/.well-known/oauth-protected-resource${server.path}` ||
          path === "/.well-known/oauth-protected-resource")
      )
        return http.route({ path, method, handler: prmHandler });
      if (method === "GET" && path === "/.well-known/oauth-authorization-server")
        return http.route({ path, method, handler: asmHandler });
      const fallback = (spec.handler as unknown as { invokeHttpAction?: HttpActionInvoker })
        .invokeHttpAction;
      if (fallback) {
        return http.route({
          path,
          method,
          handler: httpActionGeneric(async (_ctx, req) => {
            const active = await resolveServer(req);
            return (
              active === server
                ? fallback
                : (getServerRouteInvoker(active, method, path) ?? fallback)
            )(req);
          }),
        });
      }
    }
    http.route(spec);
  };
  server.registerRoutes(proxyHttp);

  const preflight = httpActionGeneric(
    async () => new Response(null, { status: 204, headers: PUBLIC_OAUTH_CORS }),
  );
  for (const path of [
    `/.well-known/oauth-authorization-server${server.path}`,
    "/.well-known/openid-configuration",
    `/.well-known/openid-configuration${server.path}`,
  ]) {
    http.route({ path, method: "GET", handler: asmHandler });
    http.route({ path, method: "OPTIONS", handler: preflight });
  }
}
