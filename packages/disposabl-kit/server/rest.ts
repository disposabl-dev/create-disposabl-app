import { toJsonSchema, type JSONSchema } from "@convex-dev/mcp";
import type { HttpRouter } from "convex/server";
import { ConvexError, convexToJson, v, type GenericValidator, type Value } from "convex/values";
import { api } from "../../backend/convex/_generated/api";
import { httpAction, type ActionCtx } from "../../backend/convex/_generated/server";
import { siteOrigin } from "./authSettings";
import { billingAvailable } from "./billing/index";
import { mcp, service } from "./mcp";
import { invoke, operations, validate, type Operation } from "./operations";
import { isAppRequest, readBody, reply, requestClient } from "./requests";

const plainText = (field: GenericValidator | undefined) => field && ["string", "id", "bytes", "int64"].includes(field.kind);
const queryArgs = (op: Operation, search: URLSearchParams) => Object.fromEntries([...search].map(([k, val]) => {
  if (search.getAll(k).length !== 1) throw new Error("Repeated query parameter");
  return [k, plainText(op.args[k]) ? val : JSON.parse(val)];
}));

export type SandboxAuthorization = (ctx: ActionCtx, request: Request) => Promise<{
  userId: string;
  allows: (operation: Operation, args: Record<string, Value>) => boolean | Promise<boolean>;
  onSuccess?: (operation: Operation, args: Record<string, Value>) => Promise<unknown>;
} | null>;

function endpoint(op: Operation, authentication: boolean, authorizeSandbox?: SandboxAuthorization) {
  const secured = authentication || op.usesUser;
  return httpAction(async (ctx, req) => {
    const sandbox = secured ? await authorizeSandbox?.(ctx, req) : null;
    const user = secured && !sandbox ? await mcp.authenticate(ctx, req) : null;
    if (secured && !user && !sandbox) return Response.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
    if (user && !user.scopes.includes(op.scope)) return reply({ error: "insufficient_scope" }, 403);
    if (req.method !== op.method) return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: op.method } });
    if (op.method === "POST" && req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return reply({ error: "expected_json_body" }, 415);
    let input: unknown;
    try { input = op.method === "GET" ? queryArgs(op, new URL(req.url).searchParams) : await req.json(); } catch { return reply({ error: "invalid_arguments" }, 400); }
    const parsed = validate(op, input);
    if (!parsed.ok) return reply({ error: "invalid_arguments" }, 400);
    try {
      const args = parsed.value as Record<string, Value>;
      if (sandbox && !await sandbox.allows(op, args)) return reply({ error: "insufficient_scope" }, 403);
      const output = await invoke(ctx, op, args, sandbox?.userId ?? user?.userId);
      await sandbox?.onSuccess?.(op, args);
      return Response.json(convexToJson(output), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string") return reply({ error: error.data }, 400);
      throw error;
    }
  });
}

const encoded = (k: string): JSONSchema => ({ type: "object", properties: { [k]: { type: "string", contentEncoding: "base64" } }, required: [k], additionalProperties: false });
function resultSchema(validator: GenericValidator): JSONSchema {
  switch (validator.kind) {
    case "int64": return encoded("$integer");
    case "bytes": return encoded("$bytes");
    case "float64": return { anyOf: [{ type: "number" }, encoded("$float")] };
    case "literal": return { const: convexToJson(validator.value) };
    case "array": return { type: "array", items: resultSchema(validator.element) };
    case "record": return { type: "object", additionalProperties: resultSchema(validator.value) };
    case "object": return { ...toJsonSchema(validator), properties: Object.fromEntries(Object.entries(validator.fields as Record<string, GenericValidator>).map(([n, f]) => [n, resultSchema(f)])) };
    case "union": return { anyOf: validator.members.map(resultSchema) };
    default: return toJsonSchema(validator);
  }
}

const content = (schema: JSONSchema) => ({ "application/json": { schema } });
const openapi = (authentication: boolean) => httpAction(async () => Response.json({
  openapi: "3.1.2", info: { title: service.title, version: service.version },
  "x-disposabl": { authentication, payments: billingAvailable() },
  servers: [{ url: siteOrigin() }], security: [{ apiKey: [] }],
  components: { securitySchemes: { apiKey: { type: "http", scheme: "bearer" } } },
  paths: Object.fromEntries(operations.map(op => [op.path, {
    [op.method.toLowerCase()]: {
      operationId: op.name, description: op.description, ...(!authentication && !op.usesUser ? { security: [] } : {}), "x-required-scope": op.scope,
      ...(op.method === "GET"
        ? { parameters: Object.entries(op.args).map(([name, field]) => ({ name, in: "query", required: field.isOptional === "required", ...(plainText(field) ? { schema: toJsonSchema(field) } : { content: content(toJsonSchema(field)) }) })) }
        : { requestBody: { required: true, content: content(toJsonSchema(v.object(op.args))) } }),
      responses: { 200: { description: "Success", content: content(resultSchema(op.returns)) }, 400: { description: "Invalid arguments" }, 401: { description: "Unauthorized" }, 403: { description: "Forbidden" } },
    },
  }])),
}, { headers: { "Cache-Control": "no-cache" } }));

export function registerRest(http: HttpRouter, config: { authentication: boolean; payments: boolean }, authorizeSandbox?: SandboxAuthorization) {
  for (const op of operations) {
    const h = endpoint(op, config.authentication, authorizeSandbox);
    http.route({ path: op.path, method: "GET", handler: h });
    http.route({ path: op.path, method: "POST", handler: h });
  }
  http.route({ path: "/openapi.json", method: "GET", handler: openapi(config.authentication) });
  if (config.authentication) http.route({ path: "/api/users/current", method: "GET", handler: httpAction(async (ctx, req) => {
    const user = await authorizeSandbox?.(ctx, req) ?? await mcp.authenticate(ctx, req);
    return user ? reply({ id: user.userId }) : reply({ error: "unauthorized" }, 401);
  }) });
}

const appCall = httpAction(async (ctx, req) => {
  const web = new URL(req.url).pathname.endsWith("/web");
  if (!isAppRequest(req, web)) return reply({ error: "FORBIDDEN" }, 403);
  if (req.headers.get("Content-Type")?.split(";")[0] !== "application/json") return reply({ error: "EXPECTED_JSON" }, 415);
  const client = await requestClient(req, web);
  const userId = await client?.query(api.auth.viewerId, {}).catch(() => null);
  if (!userId) return reply({ error: "SIGN_IN_REQUIRED" }, 401);
  const body = await readBody(req, 200_000);
  const op = operations.find(o => o.id === body?.operation);
  if (!op) return reply({ error: "NOT_FOUND" }, 404);
  const parsed = validate(op, body?.args);
  if (!parsed.ok) return reply({ error: "INVALID_REQUEST" }, 400);
  try {
    return Response.json(convexToJson(await invoke(ctx, op, parsed.value as Record<string, Value>, userId)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ConvexError && typeof error.data === "string") return reply({ error: error.data }, 400);
    throw error;
  }
});

export function registerAppOperations(http: HttpRouter, web: boolean, native: boolean) {
  if (web) http.route({ path: "/api/platform/web", method: "POST", handler: appCall });
  if (native) http.route({ path: "/api/platform/native", method: "POST", handler: appCall });
}
