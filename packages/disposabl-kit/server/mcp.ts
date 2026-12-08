import { v, type Value } from "convex/values";
import { McpServer, tool, type ToolCtx } from "@convex-dev/mcp";
import { getAuthUserId } from "@convex-dev/auth/server";
import { platform } from "./platform";
import { internalMutation } from "../../backend/convex/_generated/server";
import { components } from "../../backend/convex/_generated/api";
import { siteOrigin } from "./authSettings";
import { invoke, operations } from "./operations";

export const service = { name: "disposabl-exact", title: "Disposabl Exact", version: "0.1.0" };
const tools = Object.fromEntries(operations.map(op => [op.name, tool({
  args: op.args, returns: op.returns, description: op.description, scope: op.scope,
  annotations: { readOnlyHint: op.scope === "read" },
  handler: (ctx, args, user) => invoke(ctx, op, args as Record<string, Value>, user.userId),
})]));

class AppMcpServer extends McpServer {
  override async authenticate(ctx: ToolCtx, req: Request) {
    const user = await super.authenticate(ctx, req);
    return !platform.oauth && user?.clientId !== undefined ? null : user;
  }
  override async handleMcp(ctx: ToolCtx, req: Request) {
    if (platform.mcp) return super.handleMcp(ctx, req);
    return new Response(null, { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${this.issuer}/.well-known/oauth-protected-resource/mcp"` } });
  }
}

export const mcp: McpServer = new AppMcpServer(components.mcp, {
  ...service, siteUrl: siteOrigin(), consentUrl: `${siteOrigin()}/consent`,
  refreshTokenTtlMs: 30 * 24 * 60 * 60_000, tools,
  scopes: { read: "Read app data", write: "Change app data and run actions" },
});

const platformUser = (ctx: { auth: Parameters<typeof getAuthUserId>[0]["auth"] }) =>
  "runQuery" in ctx && typeof ctx.runQuery === "function" ? getAuthUserId(ctx as Parameters<typeof getAuthUserId>[0]) : Promise.resolve(null);

export const { authorize } = mcp.api({ getUserId: ctx => platform.oauth ? platformUser(ctx) : Promise.resolve(null) });
export const { createApiKey, listConnections, revokeConnection } = mcp.api({ getUserId: ctx => platform.credentials ? platformUser(ctx) : Promise.resolve(null) });
export const { createApiKeyForUser } = mcp.internalApi();

export const createServiceUser = internalMutation({
  args: { name: v.string() }, returns: v.id("users"),
  handler: (ctx, { name }) => {
    if (!platform.api && !platform.mcp) throw new Error("Enable api or mcp in disposabl.json");
    const label = name.trim();
    if (!label || label.length > 120) throw new Error("Use a service name between 1 and 120 characters");
    return ctx.db.insert("users", { name: label });
  },
});

export const revokeServiceKey = internalMutation({
  args: { userId: v.id("users"), id: v.string() }, returns: v.null(),
  handler: async (ctx, { userId, id }) => {
    await ctx.runMutation(components.mcp.grants.revoke, { userId, grantId: id });
    return null;
  },
});
