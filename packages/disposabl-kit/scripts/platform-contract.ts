import { toJsonSchema } from "@convex-dev/mcp";
import type { FunctionType } from "convex/server";
import { v, type GenericValidator, type PropertyValidators } from "convex/values";
import type { McpUiCsp, McpUiMeta } from "../server/lib/functions";
import { normalizeUiTarget } from "../server/lib/mcpApps";

export const PLATFORM_SPEC_FILE = "platforms.generated.json";

export type ExposedDefinition = {
  kind: FunctionType;
  platforms?: boolean | { api?: boolean; mcp?: boolean };
  args: PropertyValidators;
  returns: GenericValidator;
  description?: string;
  destructive?: boolean;
  ui?: string | McpUiMeta;
};
export type JsonSchema = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  format?: string;
  pattern?: string;
  contentEncoding?: string;
  description?: string;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
};
export type PlatformUiBinding = {
  slug: string;
  target: string;
  exportName?: string;
  title?: string;
  description?: string;
  visibility?: Array<"model" | "app">;
  csp?: McpUiCsp;
  prefersBorder?: boolean;
};
export type PlatformOperation = {
  path: string;
  name: string;
  kind: FunctionType;
  method: "GET" | "POST" | "DELETE";
  destructive: boolean;
  description: string;
  platforms: { api: boolean; mcp: boolean };
  ui?: PlatformUiBinding;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
};
export type PlatformAppMeta = { name: string; version: string; scheme: string };
export type PlatformCliMeta = {
  name: string;
  packageName: string;
  bin: string;
  scheme: string;
  private: boolean;
  defaultOrigin?: string;
  defaultCloudOrigin?: string;
};
export type PlatformSpec = {
  version: 1;
  app: PlatformAppMeta;
  cli: PlatformCliMeta | null;
  operations: PlatformOperation[];
};
export type PlatformContractOperation = Omit<PlatformOperation, "description" | "ui">;
export type PlatformContract = { version: 1; operations: PlatformContractOperation[] };
export type BreakingChange = {
  operation: string;
  platforms: string[];
  path: string;
  message: string;
};
export type ProjectConfigInput = { name?: string; version?: string; scheme?: string };
export type CliPackageInput = {
  name?: string;
  private?: boolean;
  bin?: string | Record<string, string>;
  disposabl?: { origin?: string; cloudOrigin?: string };
};

const ID_DESC = /^ID of a document in "(.+)"$/;

export function isBreakingOverrideEnabled(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (argv.includes("--allow-breaking") || argv.includes("--override-breaking")) return true;
  return /^(1|true|yes)$/.test(
    (env.ALLOW_BREAKING_CHANGES ?? env.DISPOSABL_ALLOW_BREAKING_CHANGES ?? "").trim().toLowerCase(),
  );
}

function normalizeUiBinding(ui: string | McpUiMeta | undefined): PlatformUiBinding | undefined {
  if (!ui) return undefined;
  const cfg = typeof ui === "string" ? { component: ui } : ui;
  const raw = cfg.component ?? cfg.resource;
  if (!raw) return undefined;
  const out: PlatformUiBinding = normalizeUiTarget(raw);
  if (cfg.export) out.exportName = cfg.export;
  if (cfg.title) out.title = cfg.title;
  if (cfg.description) out.description = cfg.description;
  if (cfg.visibility?.length) out.visibility = cfg.visibility;
  if (cfg.csp) out.csp = cfg.csp;
  if (cfg.prefersBorder !== undefined) out.prefersBorder = cfg.prefersBorder;
  return out;
}

export function extractExposedOperations(
  modules: Record<string, Record<string, unknown>>,
  exposedMap: WeakMap<object, ExposedDefinition>,
): PlatformOperation[] {
  const ops: PlatformOperation[] = [];
  for (const [mod, exports] of Object.entries(modules)) {
    for (const [exportName, fn] of Object.entries(exports)) {
      const def =
        fn && (typeof fn === "object" || typeof fn === "function")
          ? exposedMap.get(fn as object)
          : undefined;
      if (!def?.platforms) continue;
      const api = def.platforms === true || def.platforms.api === true,
        mcp = def.platforms === true || def.platforms.mcp === true;
      if (!api && !mcp) continue;
      const { userId: _u, ...args } = def.args,
        path = [mod.replace(/(^|\/)internal$/, ""), exportName].filter(Boolean).join("/");
      const destructive = Boolean(def.destructive),
        ui = mcp ? normalizeUiBinding(def.ui) : undefined;
      ops.push({
        path,
        name: path.replaceAll("/", "_"),
        kind: def.kind,
        method: destructive ? "DELETE" : def.kind === "query" ? "GET" : "POST",
        destructive,
        description: def.description?.trim() || path,
        platforms: { api, mcp },
        ...(ui ? { ui } : {}),
        inputSchema: toJsonSchema(v.object(args as Record<string, GenericValidator>)) as JsonSchema,
        outputSchema: toJsonSchema(def.returns) as JsonSchema,
      });
    }
  }
  return ops.sort((a, b) => a.path.localeCompare(b.path));
}

export function buildPlatformSpec(options: {
  operations: readonly PlatformOperation[];
  project?: ProjectConfigInput;
  cliPkg?: CliPackageInput | null;
  hasCli: boolean;
}): PlatformSpec {
  const name = options.project?.name?.trim() || "App",
    version = options.project?.version?.trim() || "1.0.0",
    pkg = options.cliPkg ?? {};
  const bin =
    (typeof pkg.bin === "string"
      ? pkg.name?.replace(/^@[^/]+\//, "")
      : pkg.bin && Object.keys(pkg.bin)[0]) ||
    options.project?.scheme ||
    "app";
  const scheme = options.project?.scheme?.trim() || bin;
  return {
    version: 1,
    app: { name, version, scheme },
    cli: options.hasCli
      ? {
          name,
          packageName: pkg.name || bin,
          bin,
          scheme,
          private: Boolean(pkg.private),
          ...(pkg.disposabl?.origin ? { defaultOrigin: pkg.disposabl.origin } : {}),
          ...(pkg.disposabl?.cloudOrigin ? { defaultCloudOrigin: pkg.disposabl.cloudOrigin } : {}),
        }
      : null,
    operations: [...options.operations].sort((a, b) => a.path.localeCompare(b.path)),
  };
}

export const toPlatformContract = (
  ops: readonly PlatformContractOperation[],
): PlatformContract => ({
  version: 1,
  operations: ops.map(
    ({ path, name, kind, method, destructive, platforms, inputSchema, outputSchema }) => ({
      path,
      name,
      kind,
      method,
      destructive,
      platforms,
      inputSchema,
      outputSchema,
    }),
  ),
});

const isAny = (s: JsonSchema) =>
  s.type === undefined && s.const === undefined && s.enum === undefined && s.anyOf === undefined;
const isObj = (s: JsonSchema) => s.type === "object" && s.properties !== undefined;
const isRec = (s: JsonSchema): s is JsonSchema & { additionalProperties: JsonSchema } =>
  s.type === "object" &&
  !s.properties &&
  typeof s.additionalProperties === "object" &&
  s.additionalProperties !== null;
const literals = (s: JsonSchema) =>
  s.const !== undefined ? [s.const] : Array.isArray(s.enum) ? s.enum : null;
const eq = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
const flatten = (s: JsonSchema): JsonSchema[] =>
  Array.isArray(s.anyOf)
    ? s.anyOf.flatMap(flatten)
    : Array.isArray(s.enum)
      ? s.enum.map((c) => ({ const: c }))
      : [s];
const strKind = (s: JsonSchema) =>
  s.format === "int64"
    ? "int64"
    : s.contentEncoding === "base64"
      ? "bytes"
      : typeof s.description === "string" && ID_DESC.exec(s.description)
        ? `id:${ID_DESC.exec(s.description)![1]}`
        : "string";
const matchesPrimitive = (val: unknown, s: JsonSchema) =>
  isAny(s) ||
  (s.type === "null"
    ? val === null
    : s.type === "boolean" || s.type === "number"
      ? typeof val === s.type
      : s.type === "string" && typeof val === "string" && strKind(s) === "string");
const discriminators = (s: JsonSchema): Array<[string, unknown]> =>
  isObj(s)
    ? Object.entries(s.properties ?? {})
        .filter(([, p]) => p.const !== undefined)
        .map(([k, p]) => [k, p.const])
    : [];

function fmt(s: JsonSchema): string {
  if (isAny(s)) return "any";
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (Array.isArray(s.enum)) return s.enum.map((x) => JSON.stringify(x)).join(" | ");
  if (Array.isArray(s.anyOf)) return s.anyOf.map(fmt).join(" | ");
  if (s.type === "string") {
    const k = strKind(s);
    return k.startsWith("id:") ? `id("${k.slice(3)}")` : k;
  }
  if (s.type === "array") return `${fmt(s.items ?? {})}[]`;
  if (isRec(s)) return `Record<string, ${fmt(s.additionalProperties)}>`;
  if (isObj(s)) {
    const discs = discriminators(s),
      keys = Object.keys(s.properties ?? {});
    if (discs.length)
      return `{ ${discs.map(([k, val]) => `${k}: ${JSON.stringify(val)}`).join(", ")}, ... }`;
    return keys.length
      ? `{ ${keys.slice(0, 3).join(", ")}${keys.length > 3 ? ", ..." : ""} }`
      : "{}";
  }
  return s.type ?? "unknown";
}

function matchObjectVariant(
  target: JsonSchema,
  candidates: readonly JsonSchema[],
): { schema: JsonSchema; pathSuffix: string } | null {
  const objs = isObj(target) ? candidates.filter(isObj) : [];
  if (!objs.length) return null;
  const discs = discriminators(target),
    pathSuffix = discs.length
      ? `[${discs.map(([k, val]) => `${k}=${JSON.stringify(val)}`).join(",")}]`
      : "";
  for (const cand of discs.length ? objs : []) {
    const cMap = new Map(discriminators(cand)),
      shared = discs.filter(([k]) => cMap.has(k));
    if (shared.length && shared.every(([k, val]) => eq(cMap.get(k), val)))
      return { schema: cand, pathSuffix };
  }
  return objs.length === 1 ? { schema: objs[0]!, pathSuffix } : null;
}

type Diff = { path: string; message: string };

function diffSchema(prev: JsonSchema, next: JsonSchema, dir: "in" | "out", path: string): Diff[] {
  const isIn = dir === "in",
    [sub, sup] = isIn ? [prev, next] : [next, prev];
  const order = (a: JsonSchema, b: JsonSchema): [JsonSchema, JsonSchema] =>
    isIn ? [a, b] : [b, a];
  const typeDiff = (verb = "changed"): Diff[] => [
    {
      path,
      message: `${verb} ${isIn ? "argument" : "return"} type from ${fmt(prev)} to ${fmt(next)}`,
    },
  ];
  const litMsg = (val: unknown) =>
    isIn
      ? `removed allowed value ${JSON.stringify(val)}`
      : `added return enum value ${JSON.stringify(val)}`;

  if (isAny(sup)) return [];
  if (isAny(sub)) return typeDiff(isIn ? "narrowed" : "widened");

  if (Array.isArray(sub.anyOf) || Array.isArray(sup.anyOf)) {
    const supMembers = flatten(sup),
      subMembers = Array.isArray(sub.anyOf) || Array.isArray(sub.enum) ? flatten(sub) : [sub];
    const single = subMembers.length === 1 && !Array.isArray(sub.anyOf) && !Array.isArray(sub.enum);
    return subMembers.flatMap((m) => {
      if (supMembers.some((c) => diffSchema(...order(m, c), dir, path).length === 0)) return [];
      const matched = matchObjectVariant(m, supMembers);
      if (matched)
        return diffSchema(...order(m, matched.schema), dir, `${path}${matched.pathSuffix}`);
      return single
        ? typeDiff()
        : [
            {
              path,
              message:
                m.const !== undefined
                  ? litMsg(m.const)
                  : `${isIn ? "removed" : "added return"} union variant ${fmt(m)}`,
            },
          ];
    });
  }

  const subLits = literals(sub),
    supLits = literals(sup);
  if (subLits && supLits)
    return subLits
      .filter((val) => !supLits.some((c) => eq(val, c)))
      .map((val) => ({ path, message: litMsg(val) }));
  if (subLits) return subLits.every((val) => matchesPrimitive(val, sup)) ? [] : typeDiff();
  if (supLits) return typeDiff(isIn ? "narrowed" : "widened");
  if (prev.type === "string" && next.type === "string") {
    const [a, b] = [strKind(sub), strKind(sup)];
    return a === b || (a.startsWith("id:") && b === "string") ? [] : typeDiff();
  }
  if (prev.type === "array" && next.type === "array")
    return diffSchema(prev.items ?? {}, next.items ?? {}, dir, `${path}[]`);

  if (isObj(prev) && isObj(next)) {
    const prevProps = prev.properties ?? {},
      nextProps = next.properties ?? {};
    const prevReq = new Set(prev.required ?? []),
      nextReq = new Set(next.required ?? []),
      diffs: Diff[] = [];
    for (const [k, prevProp] of Object.entries(prevProps)) {
      const fp = `${path}.${k}`;
      if (!Object.hasOwn(nextProps, k)) {
        diffs.push({ path: fp, message: `removed ${isIn ? "argument" : "return field"} "${k}"` });
        continue;
      }
      if (isIn && !prevReq.has(k) && nextReq.has(k))
        diffs.push({ path: fp, message: `argument "${k}" changed from optional to required` });
      if (!isIn && prevReq.has(k) && !nextReq.has(k))
        diffs.push({ path: fp, message: `return field "${k}" changed from required to optional` });
      diffs.push(...diffSchema(prevProp, nextProps[k]!, dir, fp));
    }
    if (isIn)
      for (const k of Object.keys(nextProps))
        if (!Object.hasOwn(prevProps, k) && nextReq.has(k))
          diffs.push({ path: `${path}.${k}`, message: `added required argument "${k}"` });
    return diffs;
  }
  if (isRec(prev) && isRec(next))
    return diffSchema(prev.additionalProperties, next.additionalProperties, dir, `${path}[*]`);
  if (isObj(sub) && isRec(sup))
    return Object.entries(sub.properties ?? {}).flatMap(([k, p]) =>
      diffSchema(...order(p, sup.additionalProperties), dir, `${path}.${k}`),
    );
  return prev.type && prev.type === next.type && prev.type !== "object" ? [] : typeDiff();
}

export function detectBreakingChanges(
  baseline: Pick<PlatformContract, "operations">,
  next: Pick<PlatformContract, "operations">,
  hasCli = false,
): BreakingChange[] {
  const nextByPath = new Map(next.operations.map((op) => [op.path, op])),
    changes: BreakingChange[] = [];
  const apiTargets = hasCli ? ["api", "cli"] : ["api"];
  for (const prev of baseline.operations) {
    const platforms = [
      ...(prev.platforms.api ? apiTargets : []),
      ...(prev.platforms.mcp ? ["mcp"] : []),
    ];
    const add = (path: string, message: string, target = platforms) =>
      changes.push({ operation: prev.path, platforms: target, path, message });
    const curr = nextByPath.get(prev.path);
    if (!curr) {
      add("", `operation removed or unexposed (was on ${platforms.join(", ")})`);
      continue;
    }
    if (prev.platforms.api && !curr.platforms.api)
      add("", hasCli ? "removed from HTTP API and CLI" : "removed from HTTP API", apiTargets);
    if (prev.platforms.mcp && !curr.platforms.mcp) add("", "removed from MCP", ["mcp"]);
    if (prev.platforms.api && curr.platforms.api && prev.method !== curr.method)
      add("", `HTTP method changed from ${prev.method} to ${curr.method}`, apiTargets);
    if (!prev.destructive && curr.destructive)
      add("", hasCli ? "marked destructive (now requires `--yes` in CLI)" : "marked destructive");
    if ((prev.kind === "query") !== (curr.kind === "query"))
      add("", `operation kind changed from ${prev.kind} to ${curr.kind}`);
    for (const d of diffSchema(prev.inputSchema, curr.inputSchema, "in", "input"))
      add(d.path, d.message);
    for (const d of diffSchema(prev.outputSchema, curr.outputSchema, "out", "output"))
      add(d.path, d.message);
  }
  return changes;
}

export function formatBreakingReport(
  changes: readonly BreakingChange[],
  override: boolean,
): string {
  const count = `${changes.length} issue${changes.length === 1 ? "" : "s"}`;
  if (override)
    return [
      `⚠ Overriding ${count} in exposed platform operations (updating packages/backend/${PLATFORM_SPEC_FILE}):`,
      ...changes.map((c) => `  • ${c.operation}: ${c.path ? `${c.path}: ` : ""}${c.message}`),
    ].join("\n");
  const grouped = new Map<string, BreakingChange[]>();
  for (const c of changes) grouped.set(c.operation, [...(grouped.get(c.operation) ?? []), c]);
  return [
    "",
    `✖ Breaking changes detected in exposed platform operations (${count}):`,
    "",
    ...[...grouped].flatMap(([op, items]) => [
      `  • ${op} [${[...new Set(items.flatMap((i) => i.platforms))].join(", ")}]`,
      ...items.map((i) => `    - ${i.path ? `${i.path}: ` : ""}${i.message}`),
      "",
    ]),
    "Action required:",
    "  1. Prefer a backwards-compatible change (keep existing fields/arguments, add new arguments as optional).",
    "  2. If you are an agent: STOP and evaluate impact or ask the user before overriding.",
    `  3. To override and update packages/backend/${PLATFORM_SPEC_FILE}, re-run with:`,
    "     bun run --cwd packages/backend generate:platforms --allow-breaking",
    "     (or ALLOW_BREAKING_CHANGES=1 bun run --cwd packages/backend generate:platforms)",
    "",
  ].join("\n");
}
