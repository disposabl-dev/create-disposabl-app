import { getAuthUserId } from "@convex-dev/auth/server";
import { checkValue, McpServer, tool, type McpServerOptions, type ToolCtx } from "@convex-dev/mcp";
import {
  httpActionGeneric,
  makeFunctionReference,
  type FunctionType,
  type HttpRouter,
} from "convex/server";
import { ConvexError, convexToJson, v, type Value } from "convex/values";
import { boundedCache } from "./cache";
import { exposed } from "./functions";
import {
  buildMcpAppRegistry,
  createStaticHostingUiLoader,
  registerMcpRoutesWithApps,
  verifyGatewayOrigin,
  type McpUiHtmlLoader,
  type StaticHostingLike,
} from "./mcpApps";

type Modules = Record<string, Record<string, unknown>>;
export const DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS = [
  "claude.ai",
  "chatgpt.com",
  "vscode.dev",
] as const;
export type CreatePlatformsOptions = Pick<
  McpServerOptions,
  "name" | "version" | "consentUrl" | "siteUrl" | "clientMetadataDocumentHosts"
> & { hosting?: StaticHostingLike; readUiHtml?: McpUiHtmlLoader };

export const defaultToolAnnotations = (op: { kind: FunctionType; destructive?: boolean }) => ({
  readOnlyHint: op.kind === "query" && !op.destructive,
  destructiveHint: Boolean(op.destructive),
  openWorldHint: op.kind === "action",
});

function operations(modules: Modules) {
  return Object.entries(modules).flatMap(([module, exports]) =>
    Object.entries(exports).flatMap(([name, fn]) => {
      const def = exposed.get(fn as object);
      if (!def?.platforms) return [];
      const { platforms, kind, destructive = false, ui } = def,
        { userId, ...args } = def.args,
        id = `${module}:${name}`;
      if (userId?.kind !== "id" || userId.tableName !== "users" || userId.isOptional !== "required")
        throw new Error(`${id} requires userId: v.id("users")`);
      const path = [module.replace(/(^|\/)internal$/, ""), name].filter(Boolean).join("/");
      return [
        {
          id,
          kind,
          args,
          path,
          destructive,
          ui,
          api: platforms === true || platforms.api === true,
          mcp: platforms === true || platforms.mcp === true,
          name: path.replaceAll("/", "_"),
          description: def.description?.trim() || path,
          returns: def.returns,
        },
      ];
    }),
  );
}
type Operation = ReturnType<typeof operations>[number];

function invoke(ctx: ToolCtx, op: Operation, args: Record<string, Value>, userId: string) {
  const input = { ...args, userId },
    ref = <T extends FunctionType>() => makeFunctionReference<T, typeof input, Value>(op.id);
  return op.kind === "query"
    ? ctx.runQuery(ref<"query">(), input)
    : op.kind === "mutation"
      ? ctx.runMutation(ref<"mutation">(), input)
      : ctx.runAction(ref<"action">(), input);
}

async function readArgs(request: Request, op: Operation): Promise<unknown> {
  if (request.method !== "GET") {
    const body = await request.text();
    return body === "" ? {} : JSON.parse(body);
  }
  const params = new URL(request.url).searchParams;
  if (params.has("args")) {
    if (params.size !== 1) throw new Error("Ambiguous arguments");
    return JSON.parse(params.get("args")!);
  }
  const fields = Object.fromEntries(params);
  if (Object.keys(fields).length !== params.size) throw new Error("Duplicate argument");
  return Object.fromEntries(
    Object.entries(fields).map(([k, val]) => [
      k,
      !op.args[k] || checkValue(op.args[k], val).ok ? val : JSON.parse(val),
    ]),
  );
}

const apiHandler = (server: McpServer, op: Operation) =>
  httpActionGeneric(async (ctx, request) => {
    const user = await server.authenticate(ctx, request);
    if (!user || user.clientId !== undefined)
      return Response.json(
        { error: "Unauthorized" },
        { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
      );
    if (!user.scopes.includes(op.name))
      return Response.json({ error: "Insufficient scope" }, { status: 403 });
    let raw: unknown;
    try {
      raw = await readArgs(request, op);
    } catch {
      return Response.json({ error: "Invalid JSON arguments" }, { status: 400 });
    }
    const input = checkValue(v.object(op.args), raw);
    if (!input.ok) return Response.json({ error: input.error }, { status: 400 });
    try {
      return Response.json(
        convexToJson(await invoke(ctx, op, input.value as Record<string, Value>, user.userId)),
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string")
        return Response.json(
          { error: error.data },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      throw error;
    }
  });

const consentPathOf = (url: string) => {
  try {
    const { pathname, search, hash } = new URL(url);
    return pathname + search + hash;
  } catch {
    return "/connect";
  }
};

export function createPlatforms(
  component: McpServer["component"],
  modules: Modules,
  options: CreatePlatformsOptions,
) {
  const { hosting, readUiHtml, clientMetadataDocumentHosts, ...mcpOptions } = options;
  const cimdHosts = [
    ...new Set(clientMetadataDocumentHosts ?? DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS),
  ];
  const baseAllowedOrigins = [
    ...new Set([
      new URL(mcpOptions.consentUrl).origin,
      ...(mcpOptions.siteUrl ? [new URL(mcpOptions.siteUrl).origin] : []),
    ]),
  ];
  const resolvedMcpOptions = {
    ...mcpOptions,
    ...(cimdHosts.length ? { clientMetadataDocumentHosts: cimdHosts } : {}),
  };
  const all = operations(modules),
    tools: McpServerOptions["tools"] = {},
    scopes: Record<string, string> = {},
    keyScopes: Record<string, string> = {};
  const uiBindings: Array<{
    toolName: string;
    scope: string;
    description: string;
    ui: NonNullable<Operation["ui"]>;
  }> = [];
  for (const op of all) {
    if (Object.hasOwn(keyScopes, op.name)) throw new Error(`Duplicate platform name: ${op.name}`);
    keyScopes[op.name] = op.destructive ? `${op.description} (destructive)` : op.description;
    if (!op.mcp) continue;
    scopes[op.name] = keyScopes[op.name];
    tools[op.name] = tool({
      args: op.args,
      returns: op.returns,
      scope: op.name,
      description: op.description,
      annotations: defaultToolAnnotations(op),
      handler: (ctx, args, user) => invoke(ctx, op, args, user.userId),
    });
    if (op.ui)
      uiBindings.push({
        toolName: op.name,
        scope: op.name,
        description: op.description,
        ui: op.ui,
      });
  }

  const mcpApps = buildMcpAppRegistry(resolvedMcpOptions.name, uiBindings),
    uiHtmlLoader = readUiHtml ?? (hosting ? createStaticHostingUiLoader(hosting) : undefined);
  const server = new McpServer(component, {
      ...resolvedMcpOptions,
      tools,
      scopes,
      allowedOrigins: baseAllowedOrigins,
    }),
    keys = new McpServer(component, { ...resolvedMcpOptions, tools: {}, scopes: keyScopes });
  const consentPath = consentPathOf(resolvedMcpOptions.consentUrl),
    originServers = boundedCache<string, McpServer>(16);
  const resolveServer = async (request: Request) => {
    const origin = await verifyGatewayOrigin(request);
    return !origin
      ? server
      : (originServers.get(origin) ??
          originServers.set(
            origin,
            new McpServer(component, {
              ...resolvedMcpOptions,
              siteUrl: origin,
              consentUrl: new URL(consentPath, origin).href,
              tools,
              scopes,
              allowedOrigins: [...new Set([origin, ...baseAllowedOrigins])],
            }),
          ));
  };
  const auth = {
    getUserId: (ctx: Pick<ToolCtx, "auth">) =>
      getAuthUserId(ctx as Parameters<typeof getAuthUserId>[0]),
  };
  const revokeUserApiKeysByName = async (
    ctx: Pick<ToolCtx, "runQuery" | "runMutation">,
    args: { userId: string; name: string },
  ) => {
    const targetName = args.name.trim().slice(0, 100) || "API key";
    let revoked = 0;
    for (const grant of await ctx.runQuery(component.grants.list, { userId: args.userId })) {
      if (
        grant.kind === "apiKey" &&
        grant.name === targetName &&
        (await ctx.runMutation(component.grants.revoke, {
          userId: args.userId,
          grantId: grant._id,
        }))
      )
        revoked++;
    }
    return revoked;
  };
  return {
    api: { ...server.api(auth), createApiKey: keys.api(auth).createApiKey },
    internalApi: keys.internalApi(),
    revokeUserApiKeysByName,
    mcpApps,
    registerRoutes: (http: HttpRouter) => {
      registerMcpRoutesWithApps(http, server, {
        toolMeta: mcpApps.toolMeta,
        resources: mcpApps.resources,
        readHtml: uiHtmlLoader,
        resolveServer,
      });
      for (const op of all)
        if (op.api)
          http.route({
            path: `/api/${op.path}`,
            method: op.destructive ? "DELETE" : op.kind === "query" ? "GET" : "POST",
            handler: apiHandler(server, op),
          });
    },
  };
}
