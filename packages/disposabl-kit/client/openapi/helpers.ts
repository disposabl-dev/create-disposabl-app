import type {
  OpenApiDocument,
  OpenApiEndpointItem,
  OpenApiHttpMethod,
  OpenApiJsonSchema,
  OpenApiSpec,
  OpenApiTagGroup,
} from "./types";

const ID_DESC = /^ID of a document in "(.+)"$/;
const METHOD_ORDER: Record<string, number> = { GET: 0, POST: 1, PUT: 2, PATCH: 3, DELETE: 4 };
const HTTP_METHODS: readonly OpenApiHttpMethod[] = ["get", "post", "put", "patch", "delete"];
const PRIMITIVE_EXAMPLES: Record<string, unknown> = {
  null: null,
  boolean: true,
  integer: 0,
  number: 0,
};
const DEFAULT_ORIGIN = "https://your-app.convex.site";
const idTable = (s: OpenApiJsonSchema) =>
  typeof s.description === "string" ? ID_DESC.exec(s.description)?.[1] : undefined;
const trimSlash = (s: string) => s.replace(/\/+$/, "");

export const hasSchemaProps = (
  s?: OpenApiJsonSchema,
): s is OpenApiJsonSchema & { properties: Record<string, OpenApiJsonSchema> } =>
  Boolean(s?.properties && Object.keys(s.properties).length > 0);

export const formatTagLabel = (tag: string): string =>
  tag
    .split(/[-_/]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");

export function formatSchemaType(schema?: OpenApiJsonSchema): string {
  if (!schema) return "any";
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum?.length) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  const union = schema.anyOf ?? schema.oneOf;
  if (union?.length) return union.map(formatSchemaType).join(" | ");
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  if (schema.type === "string")
    return schema.format === "int64"
      ? "int64"
      : schema.contentEncoding === "base64"
        ? "bytes (base64)"
        : idTable(schema)
          ? `id<${idTable(schema)}>`
          : "string";
  if (schema.type === "array") return `${formatSchemaType(schema.items)}[]`;
  if (
    schema.type === "object" &&
    !schema.properties &&
    typeof schema.additionalProperties === "object" &&
    schema.additionalProperties
  )
    return `Record<string, ${formatSchemaType(schema.additionalProperties)}>`;
  return schema.type ?? "any";
}

export function buildExampleValue(schema?: OpenApiJsonSchema, depth = 0): unknown {
  if (!schema || depth > 4) return null;
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return schema.enum[0];
  const union = schema.anyOf ?? schema.oneOf;
  if (union?.length)
    return buildExampleValue(union.find((i) => i.type !== "null") ?? union[0], depth + 1);
  const type = Array.isArray(schema.type)
    ? (schema.type.find((t) => t !== "null") ?? schema.type[0])
    : schema.type;
  if (type && type in PRIMITIVE_EXAMPLES) return PRIMITIVE_EXAMPLES[type];
  if (type === "string")
    return schema.format === "int64"
      ? "0"
      : schema.contentEncoding === "base64"
        ? "SGVsbG8="
        : idTable(schema)
          ? `${idTable(schema)}_id`
          : "string";
  if (type === "array") return schema.items ? [buildExampleValue(schema.items, depth + 1)] : [];
  if (type === "object") {
    if (schema.properties) {
      const out: Record<string, unknown> = {},
        req = new Set(schema.required ?? []);
      for (const [k, prop] of Object.entries(schema.properties))
        if (depth === 0 || req.has(k) || Object.keys(out).length < 4)
          out[k] = buildExampleValue(prop, depth + 1);
      return out;
    }
    if (typeof schema.additionalProperties === "object" && schema.additionalProperties)
      return { key: buildExampleValue(schema.additionalProperties, depth + 1) };
  }
  return {};
}

export function buildExampleInput(endpoint: OpenApiEndpointItem): Record<string, unknown> {
  if (endpoint.method === "GET") {
    const out: Record<string, unknown> = {};
    for (const p of endpoint.parameters)
      if (p.required || Object.keys(out).length < 3) out[p.name] = buildExampleValue(p.schema, 1);
    return out;
  }
  const ex = buildExampleValue(endpoint.requestSchema, 0);
  return ex && typeof ex === "object" && !Array.isArray(ex) ? (ex as Record<string, unknown>) : {};
}

export function formatQueryUrl(path: string, values: Record<string, unknown>, origin = ""): string {
  const base = `${trimSlash(origin)}${path}`,
    entries = Object.entries(values).filter(([, v]) => v !== undefined && v !== "");
  if (!entries.length) return base;
  const params = new URLSearchParams();
  for (const [k, v] of entries) params.set(k, typeof v === "string" ? v : JSON.stringify(v));
  return `${base}?${params.toString()}`;
}

const endpointTarget = (endpoint: OpenApiEndpointItem, origin = DEFAULT_ORIGIN) => {
  const base = trimSlash(origin),
    input = buildExampleInput(endpoint);
  return {
    base,
    input,
    url:
      endpoint.method === "GET"
        ? formatQueryUrl(endpoint.path, input, base)
        : `${base}${endpoint.path}`,
  };
};

export function buildCurlSnippet(endpoint: OpenApiEndpointItem, origin = DEFAULT_ORIGIN): string {
  const { input, url } = endpointTarget(endpoint, origin);
  return endpoint.method === "GET"
    ? `curl -X GET "${url}" \\\n  -H "Authorization: Bearer $API_KEY"`
    : `curl -X ${endpoint.method} "${url}" \\\n  -H "Authorization: Bearer $API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(input, null, 2)}'`;
}

export function buildFetchSnippet(endpoint: OpenApiEndpointItem, origin = DEFAULT_ORIGIN): string {
  const { input, url } = endpointTarget(endpoint, origin);
  if (endpoint.method === "GET")
    return `const response = await fetch("${url}", {\n  headers: {\n    Authorization: \`Bearer \${process.env.API_KEY}\`,\n  },\n})\nconst data = await response.json()`;
  return `const response = await fetch("${url}", {\n  method: "${endpoint.method}",\n  headers: {\n    Authorization: \`Bearer \${process.env.API_KEY}\`,\n    "Content-Type": "application/json",\n  },\n  body: JSON.stringify(${JSON.stringify(input, null, 2).replace(/\n/g, "\n  ")}),\n})\nconst data = await response.json()`;
}

export function buildPythonSnippet(endpoint: OpenApiEndpointItem, origin = DEFAULT_ORIGIN): string {
  const { base, input } = endpointTarget(endpoint, origin);
  const extra =
    endpoint.method === "GET"
      ? Object.keys(input).length
        ? `\n    params=${JSON.stringify(input)},`
        : ""
      : `\n    json=${JSON.stringify(input, null, 4)},`;
  return `import os, requests\n\nresponse = requests.${endpoint.method.toLowerCase()}(\n    "${base}${endpoint.path}",\n    headers={"Authorization": f"Bearer {os.environ['API_KEY']}"},${extra}\n)\ndata = response.json()`;
}

export function parseOpenApiSpec(spec: OpenApiSpec): OpenApiDocument {
  const byTag = new Map<string, OpenApiEndpointItem[]>(),
    methodSet = new Set<Uppercase<OpenApiHttpMethod>>();
  for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const m of pathItem ? HTTP_METHODS : []) {
      const op = pathItem?.[m];
      if (!op) continue;
      const method = m.toUpperCase() as Uppercase<OpenApiHttpMethod>,
        tag = op.tags?.[0] || path.replace(/^\/api\//, "").split("/")[0] || "general";
      methodSet.add(method);
      const item: OpenApiEndpointItem = {
        id: `${m}-${op.operationId || path.replace(/[^a-zA-Z0-9]+/g, "-")}`,
        operationId: op.operationId || `${m}_${path.replace(/^\/+/, "").replaceAll("/", "_")}`,
        method,
        path,
        tag,
        summary: op.summary || op.description || path,
        description: op.description || op.summary || "",
        scope: op["x-disposabl-scope"] || op.operationId,
        kind: op["x-disposabl-kind"],
        destructive: Boolean(op["x-disposabl-destructive"]),
        parameters: op.parameters ?? [],
        requestSchema: op.requestBody?.content?.["application/json"]?.schema,
        responseSchema: op.responses?.["200"]?.content?.["application/json"]?.schema,
        responses: Object.entries(op.responses ?? {}).map(([status, r]) => ({
          status,
          description: r.description,
          schema: r.content?.["application/json"]?.schema,
        })),
      };
      (byTag.get(tag) ?? (byTag.set(tag, []), byTag.get(tag)!)).push(item);
    }
  }
  const groups: OpenApiTagGroup[] = [...byTag.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, endpoints]) => ({
      tag,
      label: formatTagLabel(tag),
      endpoints: endpoints.sort(
        (a, b) =>
          a.path.localeCompare(b.path) ||
          (METHOD_ORDER[a.method] ?? 9) - (METHOD_ORDER[b.method] ?? 9),
      ),
    }));
  return {
    appName: spec.info?.title?.replace(/\s+API$/i, "") || "App",
    version: spec.info?.version || "1.0.0",
    description: spec.info?.description || "HTTP API reference.",
    serverUrl: spec.servers?.[0]?.url,
    totalEndpoints: groups.reduce((sum, g) => sum + g.endpoints.length, 0),
    methods: [...methodSet].sort((a, b) => (METHOD_ORDER[a] ?? 9) - (METHOD_ORDER[b] ?? 9)),
    groups,
    spec,
  };
}

const schemaLine = (
  name: string,
  schema: OpenApiJsonSchema | undefined,
  req?: boolean,
  desc?: string,
  indent = "",
) =>
  `${indent}- \`${name}\` (\`${formatSchemaType(schema)}\`)${req ? " *(required)*" : ""}${desc ? ` — ${desc}` : ""}`;

function renderSchemaBullets(schema?: OpenApiJsonSchema, indent = ""): string[] {
  if (!schema) return [];
  if (schema.type !== "object" || !schema.properties)
    return [`${indent}- Type: \`${formatSchemaType(schema)}\``];
  const req = new Set(schema.required ?? []);
  return Object.entries(schema.properties).flatMap(([k, p]) => [
    schemaLine(k, p, req.has(k), p.description, indent),
    ...(p.type === "object" && p.properties && indent.length < 6
      ? renderSchemaBullets(p, `${indent}  `)
      : []),
  ]);
}

export function formatEndpointMarkdown(
  endpoint: OpenApiEndpointItem,
  origin = DEFAULT_ORIGIN,
): string {
  const lines = [
    `### \`${endpoint.method} ${endpoint.path}\``,
    "",
    ...(endpoint.description ? [endpoint.description, ""] : []),
    `- **Operation ID:** \`${endpoint.operationId}\``,
    `- **Scope:** \`${endpoint.scope}\``,
    ...(endpoint.destructive ? ["- **Destructive:** Yes"] : []),
    "",
  ];
  if (endpoint.parameters.length)
    lines.push(
      "#### Query Parameters",
      "",
      ...endpoint.parameters.map((p) => schemaLine(p.name, p.schema, p.required, p.description)),
      "",
    );
  if (hasSchemaProps(endpoint.requestSchema))
    lines.push(
      "#### Request Body (`application/json`)",
      "",
      ...renderSchemaBullets(endpoint.requestSchema),
      "",
    );
  if (endpoint.responseSchema)
    lines.push("#### Response (`200 OK`)", "", ...renderSchemaBullets(endpoint.responseSchema), "");
  return [...lines, "#### Example", "", "```bash", buildCurlSnippet(endpoint, origin), "```"].join(
    "\n",
  );
}

export function formatOpenApiMarkdown(spec: OpenApiSpec, origin = DEFAULT_ORIGIN): string {
  const doc = parseOpenApiSpec(spec);
  return (
    [
      `# ${spec.info.title}`,
      "",
      spec.info.description || `OpenAPI ${spec.openapi} reference for ${doc.appName}.`,
      "",
      `- **OpenAPI Version:** \`${spec.openapi}\``,
      `- **API Version:** \`${doc.version}\``,
      "- **Machine-readable spec:** `/openapi.json`",
      "- **Authentication:** `Authorization: Bearer <api_key>`",
      `- **Endpoints:** ${doc.totalEndpoints}`,
      "",
      ...doc.groups.flatMap((g) => [
        `## ${g.label}`,
        "",
        ...g.endpoints.flatMap((e) => [formatEndpointMarkdown(e, origin), ""]),
      ]),
    ]
      .join("\n")
      .trimEnd() + "\n"
  );
}
