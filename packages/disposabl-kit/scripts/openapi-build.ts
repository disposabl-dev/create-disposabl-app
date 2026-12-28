import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { formatOpenApiMarkdown, formatTagLabel } from "../client/openapi/helpers";
import type {
  OpenApiHttpMethod,
  OpenApiJsonSchema,
  OpenApiOperationObject,
  OpenApiParameter,
  OpenApiPathItem,
  OpenApiSpec,
} from "../client/openapi/types";
import { readAppManifest, readJson, readProjectManifest, writeStaticFile } from "./_util";

export { readAppManifest, readProjectManifest };

export interface OpenApiSourceOperation {
  path: string;
  name: string;
  kind: "query" | "mutation" | "action";
  method: "GET" | "POST" | "DELETE";
  destructive: boolean;
  description?: string;
  platforms?: { api?: boolean; mcp?: boolean };
  inputSchema: OpenApiJsonSchema;
  outputSchema: OpenApiJsonSchema;
}
export interface BuildOpenApiOptions {
  name: string;
  version?: string;
  description?: string;
  serverUrl?: string;
}

const errRes = (description: string) => ({
  description,
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: { error: { type: "string" } },
        required: ["error"],
      } as OpenApiJsonSchema,
    },
  },
});

function toQueryParameters(inputSchema: OpenApiJsonSchema): OpenApiParameter[] {
  const required = new Set(inputSchema.required ?? []);
  return Object.entries(inputSchema.properties ?? {}).map(([name, schema]) => ({
    name,
    in: "query",
    ...(required.has(name) ? { required: true } : {}),
    ...(schema.description ? { description: schema.description } : {}),
    schema,
  }));
}

export function buildOpenApiSpec(
  operations: readonly OpenApiSourceOperation[],
  options: BuildOpenApiOptions,
): OpenApiSpec {
  const apiOps = operations
    .filter((op) => !op.platforms || op.platforms.api !== false)
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path));
  const tagSet = new Set<string>(),
    paths: Record<string, OpenApiPathItem> = {};
  for (const op of apiOps) {
    const cleanPath = op.path.replace(/^\/+/, ""),
      tag = cleanPath.split("/")[0] || "general";
    tagSet.add(tag);
    const method = op.method.toLowerCase() as OpenApiHttpMethod,
      summary = op.description?.trim() || op.path;
    const hasInput = Boolean(
      op.inputSchema.properties && Object.keys(op.inputSchema.properties).length > 0,
    );
    const opObj: OpenApiOperationObject = {
      operationId: op.name,
      summary,
      description: summary,
      tags: [tag],
      security: [{ bearerAuth: [op.name] }],
      "x-disposabl-kind": op.kind,
      "x-disposabl-scope": op.name,
      ...(op.destructive ? { "x-disposabl-destructive": true } : {}),
      ...(hasInput
        ? method === "get"
          ? { parameters: toQueryParameters(op.inputSchema) }
          : {
              requestBody: {
                required: Boolean(op.inputSchema.required?.length),
                content: { "application/json": { schema: op.inputSchema } },
              },
            }
        : {}),
      responses: {
        "200": {
          description: "Successful response",
          content: { "application/json": { schema: op.outputSchema } },
        },
        "400": errRes("Invalid arguments or domain error"),
        "401": errRes("Missing or invalid Bearer API key"),
        "403": errRes("API key does not include required scope"),
      },
    };
    (paths[`/api/${cleanPath}`] ??= {})[method] = opObj;
  }
  const appName = options.name.trim() || "App";
  return {
    openapi: "3.1.0",
    info: {
      title: `${appName} API`,
      version: options.version?.trim() || "1.0.0",
      description:
        options.description?.trim() ||
        `HTTP API specification for ${appName}. Authenticate requests with a personal Bearer API key.`,
    },
    ...(options.serverUrl ? { servers: [{ url: options.serverUrl }] } : {}),
    tags: [...tagSet]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, description: `${formatTagLabel(name)} endpoints` })),
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "API Key",
          description: "Personal API key (mcp_sk_...) passed via Authorization: Bearer <key>.",
        },
      },
    },
    paths,
  };
}

export const isApiPlatformEnabled = (rootDir: string): boolean => {
  const platforms = readAppManifest(rootDir).platforms;
  return Array.isArray(platforms) && platforms.includes("api");
};

export function collectOpenApiSpec(rootDir: string): OpenApiSpec {
  const m = readAppManifest(rootDir),
    appName = m.name?.trim() || "App",
    version = m.version?.trim() || "1.0.0";
  const spec = readJson<{
    app?: { name?: string; version?: string };
    operations?: OpenApiSourceOperation[];
  }>(join(rootDir, "packages/backend/platforms.generated.json"));
  if (spec)
    return buildOpenApiSpec(spec.operations ?? [], {
      name: spec.app?.name?.trim() || appName,
      version: spec.app?.version?.trim() || version,
    });
  const generated = readJson<OpenApiSpec>(join(rootDir, "packages/backend/openapi.generated.json"));
  if (generated)
    return {
      ...generated,
      info: {
        ...generated.info,
        title: generated.info?.title || `${appName} API`,
        version: generated.info?.version || version,
      },
    };
  return buildOpenApiSpec(
    readJson<{ operations?: OpenApiSourceOperation[] }>(
      join(rootDir, "packages/backend/platforms.contract.json"),
    )?.operations ?? [],
    { name: appName, version },
  );
}

export function writeStaticOpenApi(
  rootDir: string,
  distDir = resolve(rootDir, "apps/app/dist/static"),
): OpenApiSpec | null {
  if (!existsSync(distDir) || !isApiPlatformEnabled(rootDir)) return null;
  const spec = collectOpenApiSpec(rootDir);
  writeStaticFile(distDir, "openapi.json", JSON.stringify(spec, null, 2) + "\n");
  writeStaticFile(distDir, "openapi.md", formatOpenApiMarkdown(spec));
  return spec;
}
