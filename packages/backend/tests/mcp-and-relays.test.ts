import { McpServer, tool, type ToolCtx } from "@convex-dev/mcp";
import { verifyFeedbackJwt } from "@disposabl/kit/server/feedback";
import {
  buildMcpAppRegistry,
  GATEWAY_ORIGIN_HEADER,
  GATEWAY_ORIGIN_SIG_HEADER,
  normalizeResourceName,
  registerMcpRoutesWithApps,
  verifyGatewayOrigin,
} from "@disposabl/kit/server/lib/mcpApps";
import {
  DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS,
  defaultToolAnnotations,
} from "@disposabl/kit/server/lib/platforms.js";
import { convexTest } from "convex-test";
import { httpRouter } from "convex/server";
import { v } from "convex/values";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const SITE_URL = "https://starter.convex.site";
const RESOURCE = `${SITE_URL}/mcp`;
const savedCloudUrl = process.env.CONVEX_CLOUD_URL;

afterEach(() => {
  if (savedCloudUrl === undefined) delete process.env.CONVEX_CLOUD_URL;
  else process.env.CONVEX_CLOUD_URL = savedCloudUrl;
});

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("MCP security and feedback relay", () => {
  test("blocks MCP path traversal, rejects spoofed gateway origin, and enforces tool scopes", async () => {
    expect(normalizeResourceName("components/items/ItemsListView")).toBe("items-list-view");
    expect(() => normalizeResourceName("../evil")).toThrow(/Invalid MCP App UI target/);

    const spoofed = new Request(RESOURCE, {
      headers: {
        [GATEWAY_ORIGIN_HEADER]: "https://evil.example",
        [GATEWAY_ORIGIN_SIG_HEADER]: "AAAA".repeat(16),
      },
    });
    expect(await verifyGatewayOrigin(spoofed)).toBeNull();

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
      scopes: { items_list: "List items" },
      tools: {
        items_list: tool({
          scope: "items_list",
          description: "List items",
          annotations: defaultToolAnnotations({ kind: "query" }),
          args: {},
          returns: v.array(v.string()),
          handler: async () => ["alpha"],
        }),
      },
    });
    const registry = buildMcpAppRegistry("Starter App", [
      { toolName: "items_list", scope: "items_list", description: "List items", ui: "components/items/ItemsListView" },
    ]);

    let postHandler: ((ctx: ToolCtx, req: Request) => Promise<Response>) | null = null;
    const http = httpRouter();
    const origRoute = http.route.bind(http);
    http.route = (spec) => {
      if ("path" in spec && spec.path === "/mcp" && spec.method === "POST") {
        postHandler = (spec.handler as unknown as { _handler: (ctx: ToolCtx, req: Request) => Promise<Response> })._handler;
      }
      return origRoute(spec);
    };
    registerMcpRoutesWithApps(http, server, {
      toolMeta: registry.toolMeta,
      resources: registry.resources,
      readHtml: async () => "<!doctype html><html><body>ok</body></html>",
    });

    const tokenHash = await sha256Hex("mcp_sk_ok");
    const fakeCtx = {
      runQuery: async (ref: unknown, args: { hash: string }) =>
        ref === "tokens:verify" && args.hash === tokenHash
          ? { userId: "u1", scopes: ["items_list"], grantId: "g1", resource: RESOURCE, stale: false }
          : null,
      runMutation: async () => null,
      runAction: async () => null,
    } as unknown as ToolCtx;

    const unauth = await postHandler!(
      fakeCtx,
      new Request(RESOURCE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toContain("resource_metadata=");

    const authed = await postHandler!(
      fakeCtx,
      new Request(RESOURCE, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer mcp_sk_ok" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
    );
    expect(authed.status).toBe(200);
    const body = (await authed.json()) as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map((t) => t.name)).toEqual(["items_list"]);
  });

  test("scrubs feedback, retains on relay failure, and forwards signed deployment JWT", async () => {
    process.env.CONVEX_CLOUD_URL = "https://example.convex.cloud";
    const t = convexTest(schema, modules);
    const original = globalThis.fetch;
    const calls: Array<{ url: string; auth: string; rawBody: string }> = [];
    let fail = true;
    globalThis.fetch = (async (input, init) => {
      calls.push({
        url: String(input),
        auth: new Headers(init?.headers).get("Authorization") ?? "",
        rawBody: String(init?.body ?? ""),
      });
      if (fail) return new Response("unavailable", { status: 503 });
      return Response.json({ status: "ok", aiProcessed: true, deduplicated: false, issueNumber: 42 });
    }) as typeof fetch;

    try {
      const storageId = await t.run((ctx) =>
        ctx.storage.store(new Blob(["Bearer secret_token_abcdefghijk"], { type: "text/plain" })),
      );
      const report = await t.mutation(api.feedback.submit, {
        kind: "bug",
        message: "Failed with Bearer secret_token_abcdefghijk",
        platform: "web",
        attachments: [{ storageId, filename: "debug.txt", contentType: "text/plain" }],
      });
      const origErr = console.error;
      console.error = () => {};
      try {
        await t.finishAllScheduledFunctions(() => new Promise((r) => setTimeout(r, 5)));
      } finally {
        console.error = origErr;
      }
      expect((await t.query(internal.feedback.get, { reportId: report.reportId }))?.status).toBe("pending");
      expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).not.toBeNull();

      fail = false;
      const res = await t.action(internal.feedback.process, { reportId: report.reportId });
      expect(res.delivered).toBe(true);
      expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).toBeNull();
      const verified = await verifyFeedbackJwt(calls[1].auth.replace(/^Bearer /, ""), {
        issuer: "https://example.convex.cloud",
        expectedAudiences: ["https://example.convex.site/api/feedback"],
        rawBody: calls[1].rawBody,
        jwks: await t.jwks(),
      });
      expect(verified.reportId).toBe(report.reportId);
      expect(calls[1].rawBody).not.toContain("secret_token_abcdefghijk");
      const relayed = JSON.parse(calls[1].rawBody) as { attachments: Array<{ base64: string }> };
      const decodedAttachment = Buffer.from(relayed.attachments[0].base64, "base64").toString("utf8");
      expect(decodedAttachment).not.toContain("secret_token_abcdefghijk");
    } finally {
      globalThis.fetch = original;
    }
  });
});
