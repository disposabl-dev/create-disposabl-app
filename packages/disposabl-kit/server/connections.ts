import type { HttpRouter } from "convex/server";
import { api, components } from "../../backend/convex/_generated/api";
import { httpAction, type ActionCtx } from "../../backend/convex/_generated/server";
import { deviceConsentResult } from "./cliConsent";
import { siteOrigin } from "./authSettings";
import { privateHeaders, readBody, readRequestText, reply, requestClient } from "./requests";
import type { PlatformSelection } from "./platform";

const requestId = /^[a-zA-Z0-9_-]{1,128}$/;
type SessionClient = NonNullable<Awaited<ReturnType<typeof requestClient>>>;

const signedIn = (handler: (ctx: ActionCtx, req: Request, client: SessionClient) => Promise<Response>, form = false) =>
  httpAction(async (ctx, req) => {
    const trustedOrigin = req.method !== "POST" || req.headers.get("Origin") === siteOrigin();
    const trustedRequest = form
      ? req.headers.get("Content-Type")?.split(";")[0] === "application/x-www-form-urlencoded"
      : req.headers.get("X-Exact-Auth") === "1";
    if (!trustedOrigin || !trustedRequest) return reply({ error: "FORBIDDEN" }, 403);
    const client = await requestClient(req, true);
    if (!client || !await client.query(api.auth.viewer, {}).catch(() => null)) return reply({ error: "UNAUTHORIZED" }, 401);
    return handler(ctx, req, client);
  });

const consent = signedIn(async (ctx, req) => {
  const id = new URL(req.url).searchParams.get("request");
  if (!id || !requestId.test(id)) return reply({ error: "INVALID_REQUEST" }, 400);
  const p = await ctx.runQuery(components.mcp.oauth.getAuthRequest, { requestId: id });
  if (!p || p.status !== "pending") return reply({ error: "NOT_FOUND" }, 404);
  return reply({
    client: p.clientName || p.clientId,
    destination: p.kind === "redirect" ? p.redirectUri : "",
    userCode: p.kind === "device" ? p.userCode : "",
    scopes: p.scopes,
  });
});

const decide = signedIn(async (_ctx, req, client) => {
  const body = await readRequestText(req);
  if (body === null) return reply({ error: "INVALID_REQUEST" }, 400);
  const form = new URLSearchParams(body);
  const id = form.get("request"), decision = form.get("decision");
  if (!id || !requestId.test(id) || (decision !== "approve" && decision !== "deny")) return reply({ error: "INVALID_REQUEST" }, 400);
  const approve = decision === "approve";
  const result = await client.action(api.mcp.authorize, { requestId: id, approve, userCode: form.get("userCode") || undefined }).catch(() => null);
  if (result?.redirectUrl === null) return deviceConsentResult(approve);
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: result?.redirectUrl ?? `/consent?request=${encodeURIComponent(id)}&error=1` } });
}, true);

const list = signedIn(async (_ctx, _req, client) =>
  reply({ connections: (await client.query(api.mcp.listConnections, {})).map(({ id, name, scopes }) => ({ id, name, scopes })) }));

const change = signedIn(async (_ctx, req, client) => {
  if (req.headers.get("Content-Type")?.split(";")[0] !== "application/json") return reply({ error: "EXPECTED_JSON" }, 415);
  const body = await readBody(req);
  if (body?.operation === "revoke" && typeof body.id === "string" && body.id.length > 0 && body.id.length <= 256) {
    await client.mutation(api.mcp.revokeConnection, { id: body.id });
    return reply({ ok: true });
  }
  if (body?.operation === "create" && typeof body.name === "string" && typeof body.write === "boolean") {
    const name = body.name.trim();
    if (name.length > 0 && name.length <= 100) {
      const { apiKey } = await client.action(api.mcp.createApiKey, { name, scopes: body.write ? ["read", "write"] : ["read"] });
      return reply({ key: apiKey });
    }
  }
  return reply({ error: "INVALID_REQUEST" }, 400);
});

export function registerConnections(http: HttpRouter, config: Pick<PlatformSelection, "consent" | "credentials">) {
  if (config.consent) {
    http.route({ path: "/api/mcp/consent", method: "GET", handler: consent });
    http.route({ path: "/api/mcp/consent", method: "POST", handler: decide });
  }
  if (config.credentials) {
    http.route({ path: "/api/dashboard/api-keys", method: "GET", handler: list });
    http.route({ path: "/api/dashboard/api-keys", method: "POST", handler: change });
  }
}
