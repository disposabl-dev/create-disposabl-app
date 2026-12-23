import { resolve } from "node:path";
import { McpServer, tool, type ToolCtx } from "@convex-dev/mcp";
import {
  buildMcpAppRegistry,
  GATEWAY_ORIGIN_HEADER,
  GATEWAY_ORIGIN_SIG_HEADER,
  MCP_APP_EXTENSION_ID,
  MCP_APP_LEGACY_URI_KEY,
  MCP_APP_MIME_TYPE,
  normalizeResourceName,
  registerMcpRoutesWithApps,
  verifyGatewayOrigin,
} from "@disposabl/kit/server/lib/mcpApps";
import {
  DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS,
  defaultToolAnnotations,
} from "@disposabl/kit/server/lib/platforms.js";
import { httpRouter } from "convex/server";
import { v } from "convex/values";
import { Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, test } from "vitest";
import { disposablMcpUiPlugin } from "@disposabl/kit/eslint-mcp-ui";

const SITE_URL = "https://starter.convex.site";
const RESOURCE = `${SITE_URL}/mcp`;
const WIDGET_URI = "ui://starter-app/items-list-view.html";
const WIDGET_HTML = "<!doctype html><html><body><div id=\"root\"></div></body></html>";

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createHarness(tokensByHash: Record<string, { userId: string; scopes: string[]; grantId: string }>) {
  const fakeComponent = {
    tokens: { verify: "tokens:verify", touch: "tokens:touch" },
  } as unknown as McpServer["component"];

  const server = new McpServer(fakeComponent, {
    name: "Starter App",
    version: "0.1.0",
    consentUrl: `${SITE_URL}/connect`,
    siteUrl: SITE_URL,
    allowedOrigins: [SITE_URL],
    clientMetadataDocumentHosts: [...DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS],
    scopes: {
      items_list: "List items",
      items_get: "Get item",
      users_me: "Read profile",
    },
    tools: {
      items_list: tool({
        scope: "items_list",
        description: "List items",
        annotations: defaultToolAnnotations({ kind: "query" }),
        args: {},
        returns: v.array(v.string()),
        handler: async () => ["alpha", "beta"],
      }),
      items_get: tool({
        scope: "items_get",
        description: "Get item",
        annotations: defaultToolAnnotations({ kind: "query" }),
        args: { id: v.string() },
        returns: v.object({ id: v.string() }),
        handler: async (_ctx, { id }) => ({ id }),
      }),
      users_me: tool({
        scope: "users_me",
        description: "Read profile",
        annotations: defaultToolAnnotations({ kind: "query" }),
        args: {},
        returns: v.object({ userId: v.string() }),
        handler: async (_ctx, _args, user) => ({ userId: user.userId }),
      }),
    },
  });

  const registry = buildMcpAppRegistry("Starter App", [
    {
      toolName: "items_list",
      scope: "items_list",
      description: "List items",
      ui: { component: "components/items/ItemsListView", title: "Items" },
    },
    {
      toolName: "items_get",
      scope: "items_get",
      description: "Get item",
      ui: "components/items/ItemsListView",
    },
  ]);

  let postHandler: ((ctx: ToolCtx, req: Request) => Promise<Response>) | null = null;
  const routes = new Map<string, (ctx: ToolCtx, req: Request) => Promise<Response>>();
  const http = httpRouter();
  const originalRoute = http.route.bind(http);
  http.route = (spec) => {
    if ("path" in spec) {
      const fn = (spec.handler as unknown as { _handler: (ctx: ToolCtx, req: Request) => Promise<Response> })._handler;
      routes.set(`${spec.method} ${spec.path}`, fn);
      if (spec.path === "/mcp" && spec.method === "POST") postHandler = fn;
    }
    return originalRoute(spec);
  };

  registerMcpRoutesWithApps(http, server, {
    toolMeta: registry.toolMeta,
    resources: registry.resources,
    readHtml: async (_ctx, resource) => (resource.uri === WIDGET_URI ? WIDGET_HTML : null),
    resolveServer: async (request) => {
      const origin = request.headers.get("x-test-verified-origin");
      if (!origin) return server;
      return new McpServer(fakeComponent, {
        name: "Starter App",
        version: "0.1.0",
        consentUrl: `${origin}/connect`,
        siteUrl: origin,
        allowedOrigins: [origin, SITE_URL],
        clientMetadataDocumentHosts: [...DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS],
        scopes: server.options.scopes,
        tools: server.options.tools,
      });
    },
  });

  const fakeCtx = {
    runQuery: async (ref: unknown, args: { hash: string }) => {
      if (ref === "tokens:verify") {
        const entry = tokensByHash[args.hash];
        if (!entry) return null;
        return { ...entry, resource: RESOURCE, stale: false };
      }
      return null;
    },
    runMutation: async () => null,
    runAction: async () => null,
  } as unknown as ToolCtx;

  const invoke = (body: unknown, headers: Record<string, string> = {}) => {
    if (!postHandler) throw new Error("POST /mcp handler was not registered");
    return postHandler(
      fakeCtx,
      new Request(RESOURCE, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    );
  };

  return {
    invoke,
    fetchRoute: (method: string, path: string, headers: Record<string, string> = {}) => {
      const handler = routes.get(`${method} ${path}`);
      if (!handler) throw new Error(`Route not registered: ${method} ${path}`);
      return handler(fakeCtx, new Request(`${SITE_URL}${path}`, { method, headers }));
    },
  };
}

describe("Starter MCP Apps support", () => {
  test("normalizeResourceName validates component paths and blocks traversal", () => {
    expect(normalizeResourceName("components/items/ItemsListView")).toBe("items-list-view");
    expect(normalizeResourceName("items/ItemsListView.tsx")).toBe("items-list-view");
    expect(normalizeResourceName("items-list")).toBe("items-list");
    expect(() => normalizeResourceName("../evil")).toThrow(/Invalid MCP App UI target/);
  });

  test("serves MCP Apps capabilities, tool metadata, resources/list, resources/read, and scope checks", async () => {
    const fullToken = "mcp_sk_full";
    const limitedToken = "mcp_sk_limited";
    const { invoke } = createHarness({
      [await sha256Hex(fullToken)]: {
        userId: "user-1",
        scopes: ["items_list", "items_get", "users_me"],
        grantId: "g-1",
      },
      [await sha256Hex(limitedToken)]: {
        userId: "user-1",
        scopes: ["users_me"],
        grantId: "g-2",
      },
    });

    const authHeaders = {
      Authorization: `Bearer ${fullToken}`,
      "MCP-Protocol-Version": "2025-11-25",
    };

    // initialize advertises resources + io.modelcontextprotocol/ui
    const initRes = await invoke(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
      },
      authHeaders,
    );
    const initJson = (await initRes.json()) as any;
    expect(initJson.result.capabilities.resources).toEqual({ listChanged: false });
    expect(initJson.result.capabilities.extensions[MCP_APP_EXTENSION_ID]).toEqual({
      mimeTypes: [MCP_APP_MIME_TYPE],
    });
    expect(defaultToolAnnotations({ kind: "query" })).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
    expect(defaultToolAnnotations({ kind: "mutation" })).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    });
    expect(defaultToolAnnotations({ kind: "mutation", destructive: true })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    });
    expect(defaultToolAnnotations({ kind: "action" })).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    });

    // tools/list binds items_list and items_get to ui://starter-app/items-list.html
    const toolsRes = await invoke({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, authHeaders);
    const toolsJson = (await toolsRes.json()) as any;
    const byName = new Map<string, any>(toolsJson.result.tools.map((t: any) => [t.name, t]));
    expect(byName.get("items_list")._meta).toMatchObject({
      ui: { resourceUri: WIDGET_URI },
      [MCP_APP_LEGACY_URI_KEY]: WIDGET_URI,
    });
    expect(byName.get("items_get")._meta).toMatchObject({
      ui: { resourceUri: WIDGET_URI },
      [MCP_APP_LEGACY_URI_KEY]: WIDGET_URI,
    });
    expect(byName.get("users_me")._meta).toBeUndefined();

    // resources/list & resources/read serve the built widget HTML
    const listRes = await invoke({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} }, authHeaders);
    const listJson = (await listRes.json()) as any;
    expect(listJson.result.resources).toEqual([
      expect.objectContaining({
        uri: WIDGET_URI,
        name: "items-list-view",
        title: "Items",
        mimeType: MCP_APP_MIME_TYPE,
      }),
    ]);

    const readRes = await invoke(
      { jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: WIDGET_URI } },
      authHeaders,
    );
    const readJson = (await readRes.json()) as any;
    expect(readJson.result.contents).toEqual([
      { uri: WIDGET_URI, mimeType: MCP_APP_MIME_TYPE, text: WIDGET_HTML },
    ]);

    // Limited scope hides the resource and blocks resources/read with 403
    const limitedHeaders = { Authorization: `Bearer ${limitedToken}`, "MCP-Protocol-Version": "2025-11-25" };
    const hiddenRes = await invoke({ jsonrpc: "2.0", id: 5, method: "resources/list", params: {} }, limitedHeaders);
    expect(((await hiddenRes.json()) as any).result.resources).toEqual([]);

    const deniedRes = await invoke(
      { jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: WIDGET_URI } },
      limitedHeaders,
    );
    expect(deniedRes.status).toBe(403);

    // 2025-03-26 JSON-RPC batch works for mixed tools/list + resources/list
    const batchRes = await invoke(
      [
        { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 8, method: "resources/list", params: {} },
      ],
      { Authorization: `Bearer ${fullToken}`, "MCP-Protocol-Version": "2025-03-26" },
    );
    const batchJson = (await batchRes.json()) as any[];
    expect(batchJson).toHaveLength(2);
    expect(batchJson[0].result.tools.find((t: any) => t.name === "items_list")._meta.ui.resourceUri).toBe(WIDGET_URI);
    expect(batchJson[1].result.resources[0].uri).toBe(WIDGET_URI);
  });

  test("OAuth challenges, discovery aliases, CIMD metadata, and verified gateway origin switching", async () => {
    const { invoke, fetchRoute } = createHarness({});
    for (const method of ["initialize", "resources/list"]) {
      const res = await invoke({ jsonrpc: "2.0", id: 1, method, params: {} });
      expect(res.status).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toBe(
        `Bearer resource_metadata="${SITE_URL}/.well-known/oauth-protected-resource/mcp"`,
      );
      const body = (await res.json()) as any;
      expect(body.error).toBe("unauthorized");
      expect(body.error_description).toContain(`${SITE_URL}/connect`);
      expect(body.authorization_server).toBe(`${SITE_URL}/.well-known/oauth-authorization-server`);
    }

    // Verified per-request origin overrides WWW-Authenticate, 401 body, and /.well-known/*
    const branded = "https://my-app--pr-7.disposabl.xyz";
    const brandedRes = await invoke(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { "x-test-verified-origin": branded },
    );
    expect(brandedRes.status).toBe(401);
    expect(brandedRes.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="${branded}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(((await brandedRes.json()) as any).error_description).toContain(`${branded}/connect`);
    const brandedPrm = (await (
      await fetchRoute("GET", "/.well-known/oauth-protected-resource/mcp", { "x-test-verified-origin": branded })
    ).json()) as any;
    expect(brandedPrm.resource).toBe(`${branded}/mcp`);
    expect(brandedPrm.authorization_servers).toEqual([branded]);

    const badRes = await invoke(
      { jsonrpc: "2.0", id: 2, method: "initialize", params: {} },
      { Authorization: "Bearer invalid_token" },
    );
    expect(badRes.status).toBe(401);
    expect(badRes.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
    expect(badRes.headers.get("WWW-Authenticate")).not.toContain("scope=");

    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/mcp",
      "/.well-known/openid-configuration",
      "/.well-known/openid-configuration/mcp",
    ]) {
      const res = await fetchRoute("GET", path);
      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
      const meta = (await res.json()) as any;
      expect(meta.issuer).toBe(SITE_URL);
      expect(meta.client_id_metadata_document_supported).toBe(true);
      expect((await fetchRoute("OPTIONS", path)).status).toBe(204);
      const brandedMeta = (await (await fetchRoute("GET", path, { "x-test-verified-origin": branded })).json()) as any;
      expect(brandedMeta.issuer).toBe(branded);
    }

    // ECDSA P-256 attestation rejects spoofing and cross-tenant replay
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const spki = Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
    const sig = Buffer.from(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        new TextEncoder().encode(`${SITE_URL}\n${branded}`),
      ),
    ).toString("base64url");
    expect(
      await verifyGatewayOrigin(
        new Request(`${SITE_URL}/mcp`, { headers: { [GATEWAY_ORIGIN_HEADER]: branded, [GATEWAY_ORIGIN_SIG_HEADER]: sig } }),
        spki,
      ),
    ).toBe(branded);
    expect(
      await verifyGatewayOrigin(
        new Request("https://other.convex.site/mcp", {
          headers: { [GATEWAY_ORIGIN_HEADER]: branded, [GATEWAY_ORIGIN_SIG_HEADER]: sig },
        }),
        spki,
      ),
    ).toBeNull();
    expect(
      await verifyGatewayOrigin(
        new Request(`${SITE_URL}/mcp`, {
          headers: { [GATEWAY_ORIGIN_HEADER]: "https://evil.example.com", [GATEWAY_ORIGIN_SIG_HEADER]: sig },
        }),
        spki,
      ),
    ).toBeNull();
  });

  test("disposabl/valid-mcp-ui ESLint rule catches missing or invalid MCP UI targets", () => {
    const lintFile = resolve(process.cwd(), "convex/users.ts");
    const linter = new Linter();
    const lint = (code: string) =>
      linter.verify(
        code,
        [
          {
            files: ["**/*.ts"],
            languageOptions: { parser: tsParser },
            plugins: { disposabl: disposablMcpUiPlugin },
            rules: { "disposabl/valid-mcp-ui": "error" },
          },
        ],
        { filename: lintFile },
      );

    // Existing starter component passes
    expect(
      lint(`
        export const home = internalQuery({
          platforms: true,
          ui: "components/Home",
          args: {},
          returns: v.null(),
          handler: async () => null,
        });
      `),
    ).toEqual([]);

    // Missing component fails with suggestions
    const missing = lint(`
      export const home = internalQuery({
        platforms: true,
        ui: "components/MissingView",
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(missing).toHaveLength(1);
    expect(missing[0]!.message).toContain("was not found");
    expect(missing[0]!.message).toContain("components/Home");

    // Wrong export fails
    const badExport = lint(`
      export const home = internalQuery({
        platforms: true,
        ui: { component: "components/Home", export: "Nope" },
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(badExport).toHaveLength(1);
    expect(badExport[0]!.message).toContain('does not export "Nope"');

    // Non-MCP function with ui fails
    const noMcp = lint(`
      export const home = internalQuery({
        platforms: { api: true, mcp: false },
        ui: "components/Home",
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(noMcp).toHaveLength(1);
    expect(noMcp[0]!.message).toContain("without enabling MCP");
  });
});
