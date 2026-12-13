import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { defineTestApp } from "convex-test";
import { defineSchema, httpRouter, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { createPlatforms } from "@disposabl/kit/server/lib/platforms.js";
import { components } from "../convex/_generated/api";
import schema from "../convex/schema";

const args = { userId: v.id("users"), title: v.string(), tags: v.array(v.string()), active: v.boolean() };
const returns = v.object(args);
const echo = { args, returns, handler: (_ctx: unknown, input: typeof returns.type) => input };
const examples = {
  read: internalQuery({ ...echo, platforms: true, description: "Read a record." }),
  save: internalMutation({ ...echo, platforms: { api: true, mcp: false } }),
  run: internalAction({ ...echo, platforms: true }),
  remove: internalMutation({ ...echo, platforms: true, destructive: true }),
  tool: internalQuery({ ...echo, platforms: { api: false, mcp: true } }),
  convert: internalAction({
    platforms: { api: true },
    args: { userId: v.id("users"), count: v.int64(), bytes: v.bytes() },
    returns: v.object({ count: v.string(), size: v.number() }),
    handler: (_ctx, { count, bytes }) => ({ count: count.toString(), size: bytes.byteLength }),
  }),
  hidden: internalQuery({ ...echo, platforms: false }),
  private: internalMutation(echo),
};
const options = {
  name: "demo",
  version: "1",
  siteUrl: "https://some.convex.site",
  consentUrl: "https://app.example/connect",
};
const modules = { "items/internal": examples };
const platforms = createPlatforms(components.mcp, modules, options);
const http = httpRouter();
platforms.registerRoutes(http);
const { createTest, api } = defineTestApp({ schema }).defineModules({
  ...modules,
  platformKeys: platforms.api,
  http: { default: http },
});

// The component test helpers use Vite's import.meta.glob. Load their sources with Bun.
async function setup() {
  const t = createTest();
  const mcp = Bun.resolveSync("@convex-dev/mcp/test", import.meta.dir);
  const limiter = Bun.resolveSync("@convex-dev/rate-limiter/test", mcp);
  for (const [name, file] of [
    ["mcp", mcp],
    ["mcp/rateLimiter", limiter],
  ]) {
    const dir = join(dirname(file), "component");
    const files = Array.from(new Bun.Glob("**/*.ts").scanSync(dir));
    t.registerComponent(
      name,
      (await import(join(dir, "schema.ts"))).default,
      Object.fromEntries(files.map((f) => ["./" + f, () => import(join(dir, f))])),
    );
  }

  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  const getSession = queryGeneric({
    args: { sessionId: v.string() },
    returns: v.union(v.object({ userId: v.string() }), v.null()),
    handler: (_ctx, { sessionId }) => (sessionId === "session" ? { userId } : null),
  });
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.ts": async () => ({}),
    "./public.ts": async () => ({ getSession }),
  });
  const signedIn = t.withIdentity({ subject: "session" });
  const key = await signedIn.action(api.platformKeys.createApiKey, { name: "test" });
  const headers = { Authorization: `Bearer ${key.apiKey}`, "Content-Type": "application/json" };
  const rpc = async (method: string, params = {}) => {
    const res = await t.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (await res.json()).result;
  };
  return { t, signedIn, key, headers, userId, rpc };
}

const input = { title: "123", tags: ["red", "blue"], active: true };
const body = JSON.stringify(input);

test("dispatches plain JSON through the selected HTTP method with the key owner's id", async () => {
  const { t, headers, userId } = await setup();
  for (const query of [
    new URLSearchParams({ args: body }),
    new URLSearchParams({ title: "123", tags: '["red","blue"]', active: "true" }),
  ]) {
    const res = await t.fetch(`/api/items/read?${query}`, { headers });
    expect(await res.json()).toEqual({ ...input, userId });
  }
  for (const [name, method] of [
    ["save", "POST"],
    ["run", "POST"],
    ["remove", "DELETE"],
  ]) {
    const res = await t.fetch(`/api/items/${name}`, { method, headers, body });
    expect(await res.json()).toEqual({ ...input, userId });
  }
  for (const name of ["read", "remove", "tool", "hidden", "private"]) {
    expect(http.lookup(`/api/items/${name}`, "POST")).toBeNull();
  }
  for (const name of ["save", "run", "tool", "hidden"]) {
    expect(http.lookup(`/api/items/${name}`, "GET")).toBeNull();
  }
});

test("converts decimal strings and base64 to Convex integers and bytes", async () => {
  const { t, headers } = await setup();
  const count = "9007199254740999";
  const response = await t.fetch("/api/items/convert", {
    method: "POST",
    headers,
    body: JSON.stringify({ count, bytes: "SGVsbG8=" }),
  });
  expect(await response.json()).toEqual({ count, size: 5 });
});

test("rejects invalid arguments, forged ownership, missing, restricted and revoked keys", async () => {
  const { t, signedIn, headers, key } = await setup();
  for (const invalid of ["{", "null", "[]", "{}", JSON.stringify({ ...input, userId: "other" })]) {
    expect((await t.fetch("/api/items/save", { method: "POST", headers, body: invalid })).status).toBe(400);
  }
  expect((await t.fetch("/api/items/read?args=bad", { headers })).status).toBe(400);
  expect((await t.fetch("/api/items/read")).status).toBe(401);
  const limited = await signedIn.action(api.platformKeys.createApiKey, {
    name: "read",
    scopes: ["items_read"],
  });
  const limitedHeaders = { Authorization: `Bearer ${limited.apiKey}` };
  expect(
    (await t.fetch("/api/items/remove", { method: "DELETE", headers: limitedHeaders, body })).status,
  ).toBe(403);
  await signedIn.mutation(api.platformKeys.revokeConnection, { id: key.id });
  expect((await t.fetch("/api/items/read", { headers })).status).toBe(401);
});

test("publishes only MCP tools, with annotations and no userId argument", async () => {
  const { rpc, userId } = await setup();
  const { tools } = await rpc("tools/list");
  expect(tools.map((t: { name: string }) => t.name)).toEqual([
    "items_read",
    "items_run",
    "items_remove",
    "items_tool",
  ]);
  expect(tools[0].description).toBe("Read a record.");
  expect(tools[0].annotations.readOnlyHint).toBe(true);
  expect(tools[0].inputSchema.properties).not.toHaveProperty("userId");
  expect(tools[2].annotations.destructiveHint).toBe(true);
  const call = (args: object) => rpc("tools/call", { name: "items_read", arguments: args });
  expect((await call(input)).structuredContent).toEqual({ ...input, userId });
  expect((await call({ ...input, userId })).isError).toBe(true);
});

test("OAuth discovery and consent bind the decision to a signed-in user and a single request", async () => {
  const { t, signedIn } = await setup();
  const code_verifier = randomBytes(32).toString("base64url");
  const code_challenge = createHash("sha256").update(code_verifier).digest("base64url");
  const discovery = await t.fetch("/.well-known/oauth-protected-resource/mcp");
  const resource = await discovery.json();
  expect(resource.resource).toBe(`${options.siteUrl}/mcp`);
  expect(resource.scopes_supported).not.toContain("items_save");
  const metadata = await t.fetch("/.well-known/oauth-authorization-server");
  expect(await metadata.json()).toMatchObject({
    registration_endpoint: `${options.siteUrl}/mcp/oauth/register`,
    authorization_endpoint: `${options.siteUrl}/mcp/oauth/authorize`,
    token_endpoint: `${options.siteUrl}/mcp/oauth/token`,
    revocation_endpoint: `${options.siteUrl}/mcp/oauth/revoke`,
  });
  const redirect_uri = "https://client.example/callback";
  const registered = await t.fetch("/mcp/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Agent", redirect_uris: [redirect_uri] }),
  });
  const { client_id } = await registered.json();
  for (const approve of [false, true]) {
    const query = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: "code",
      state: "example",
      scope: "items_read",
      code_challenge,
      code_challenge_method: "S256",
    });
    const res = await t.fetch(`/mcp/oauth/authorize?${query}`);
    const consent = new URL(res.headers.get("Location")!);
    expect(consent.origin + consent.pathname).toBe(options.consentUrl);
    const requestId = consent.searchParams.get("request")!;
    const request = await signedIn.query(api.platformKeys.getAuthRequest, { requestId });
    expect(request?.scopes).toEqual([{ name: "items_read", description: "Read a record." }]);
    const decision = { requestId, approve };
    await expect(t.action(api.platformKeys.authorize, decision)).rejects.toThrow("Not signed in");
    const { redirectUrl } = await signedIn.action(api.platformKeys.authorize, decision);
    const redirect = new URL(redirectUrl);
    expect(redirect.origin + redirect.pathname).toBe(redirect_uri);
    expect(redirect.searchParams.get("state")).toBe("example");
    expect(redirect.searchParams.has("code")).toBe(approve);
    if (!approve) expect(redirect.searchParams.get("error")).toBe("access_denied");
    await expect(signedIn.action(api.platformKeys.authorize, decision)).rejects.toThrow("expired");
    if (!approve) continue;

    const token = await t.fetch("/mcp/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id,
        redirect_uri,
        code_verifier,
        code: redirect.searchParams.get("code")!,
      }),
    });
    expect(token.status).toBe(200);
    const { access_token } = await token.json();
    const headers = { Authorization: `Bearer ${access_token}` };
    const listing = await t.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect((await listing.json()).result.tools).toMatchObject([{ name: "items_read" }]);
    expect((await t.fetch("/api/items/read", { headers })).status).toBe(401);
  }
});

test("refuses ambiguous routes and missing caller identity at registration", () => {
  const missingUser = internalQuery({
    platforms: true,
    args: {},
    returns: v.null(),
    handler: () => null,
  });
  expect(() => createPlatforms(components.mcp, { items: { missingUser } }, options)).toThrow("userId");
  expect(() => createPlatforms(components.mcp, { ...modules, items: examples }, options)).toThrow(
    "Duplicate",
  );
});
