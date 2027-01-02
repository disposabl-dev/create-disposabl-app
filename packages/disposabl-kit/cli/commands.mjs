import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { isCliTelemetryOptedOut, runTelemetryCommand } from "./analytics.mjs";
import {
  convexRpc,
  keysRpc,
  loginBrowser,
  loginPassword,
  loginStatus,
  logout,
  resolveApiKey,
  resolveCloudOrigin,
  resolveOrigin,
  rotateCliApiKey,
  sessionToken,
  startBrowserLogin,
  waitBrowserLogin,
} from "./auth.mjs";
import { runExplicitUpdate } from "./update.mjs";

const output = (r) => console.log(JSON.stringify(r, null, 2));
const toKebab = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
export const WHOAMI_OPERATION_PATHS = ["users/profile", "users/me"];
export const BUILTIN_COMMANDS = new Set([
  "login",
  "logout",
  "whoami",
  "keys",
  "telemetry",
  "update",
  "help",
]);
export const findWhoamiOperation = (ops) => {
  const list = Array.isArray(ops) ? ops : [];
  for (const p of WHOAMI_OPERATION_PATHS) {
    const m = list.find((o) => o?.path === p);
    if (m) return m;
  }
};

export function normalizeManifest(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Invalid platforms manifest.");
  const operations = (raw.operations || []).filter(
    (op) => !op.platforms || op.platforms.api !== false,
  );
  if (!("app" in raw) && !("cli" in raw)) return { ...raw, operations };
  const name = raw.cli?.name || raw.app?.name || "App",
    bin = raw.cli?.bin || raw.app?.scheme || "app",
    scheme = raw.cli?.scheme || raw.app?.scheme || bin;
  return {
    name,
    bin,
    scheme,
    ...(raw.cli?.defaultOrigin ? { defaultOrigin: raw.cli.defaultOrigin } : {}),
    ...(raw.cli?.defaultCloudOrigin ? { defaultCloudOrigin: raw.cli.defaultCloudOrigin } : {}),
    operations,
  };
}
export function resolveManifestPath(pkgDir) {
  for (const p of [
    join(pkgDir, "../backend/platforms.generated.json"),
    join(pkgDir, "platforms.generated.json"),
  ])
    if (existsSync(p)) return p;
  throw new Error(
    "Missing platforms.generated.json. Run `bun run --cwd packages/backend generate:platforms`.",
  );
}
export const loadManifest = (pkgDir) =>
  normalizeManifest(JSON.parse(readFileSync(resolveManifestPath(pkgDir), "utf8")));

export function extractGlobalFlags(argv) {
  let origin,
    noUpdate = false,
    help = false,
    version = false;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (a === "--origin") {
      if (i + 1 >= argv.length) throw new Error("Option --origin requires a value.");
      origin = argv[++i];
    } else if (a.startsWith("--origin=")) origin = a.slice(9);
    else if (a === "--no-update") noUpdate = true;
    else if (a === "--help" || a === "-h") help = true;
    else if ((a === "--version" || a === "-v") && rest.length === 0) version = true;
    else rest.push(a);
  }
  return { origin, noUpdate, help, version, rest };
}

function buildTree(operations) {
  const root = { children: new Map(), aliases: new Map(), op: null };
  for (const op of operations) {
    if (op.platforms?.api === false) continue;
    let node = root;
    const raw = op.path.split("/"),
      segs = op.command || raw.map(toKebab),
      aliases = op.aliases || raw.map((s, i) => (s === segs[i] ? "" : s));
    for (let i = 0; i < segs.length; i++) {
      if (!node.children.has(segs[i]))
        node.children.set(segs[i], {
          name: segs[i],
          children: new Map(),
          aliases: new Map(),
          op: null,
        });
      if (aliases[i] && aliases[i] !== segs[i]) node.aliases.set(aliases[i], segs[i]);
      node = node.children.get(segs[i]);
    }
    node.op = op;
  }
  return root;
}

const BUILTIN_SUBCOMMANDS = {
  login: new Set(["status"]),
  keys: new Set(["create", "list", "revoke"]),
  telemetry: new Set(["status", "on", "off", "enable", "disable"]),
};

function customCommandSubcommands(cmd) {
  if (!cmd || typeof cmd !== "object") return null;
  if (Array.isArray(cmd.subcommands)) {
    return new Set(cmd.subcommands.filter((s) => typeof s === "string" && /^[a-z][a-z0-9-]*$/.test(s)));
  }
  if (cmd.subcommands instanceof Set) {
    return new Set([...cmd.subcommands].filter((s) => typeof s === "string" && /^[a-z][a-z0-9-]*$/.test(s)));
  }
  if (typeof cmd.usage === "string") {
    const match = cmd.usage.match(/\[([a-z][a-z0-9-]*(?:\|[a-z][a-z0-9-]*)+)\]/);
    if (match) return new Set(match[1].split("|"));
  }
  return null;
}

/**
 * Derive a safe, low-cardinality telemetry command name from parsed CLI flags.
 * Only emits recognized built-in, custom, or manifest operation command words—never
 * inline flags (`--email=...`), flag values, or arbitrary positional user arguments.
 */
export function resolveTelemetryCommandName(flags, manifest, customCommands = {}) {
  if (flags?.version) return "version";
  if (flags?.help || !Array.isArray(flags?.rest) || !flags.rest.length) return "help";
  const [first, second] = flags.rest;
  if (typeof first !== "string" || !first || first.startsWith("-")) return "unknown";

  if (customCommands && Object.prototype.hasOwnProperty.call(customCommands, first)) {
    const subs = customCommandSubcommands(customCommands[first]);
    if (typeof second === "string" && !second.startsWith("-") && subs?.has(second)) {
      return `${first} ${second}`;
    }
    return first;
  }

  if (BUILTIN_COMMANDS.has(first)) {
    const subs = BUILTIN_SUBCOMMANDS[first];
    if (typeof second === "string" && !second.startsWith("-") && subs?.has(second)) {
      return `${first} ${second}`;
    }
    return first;
  }

  const tree = buildTree(Array.isArray(manifest?.operations) ? manifest.operations : []);
  let node = tree;
  const matched = [];
  for (const token of flags.rest) {
    if (typeof token !== "string" || !token || token.startsWith("-")) break;
    const key = node.children.has(token) ? token : node.aliases.get(token);
    if (!key) break;
    matched.push(key);
    node = node.children.get(key);
  }
  return matched.length ? matched.join(" ") : "unknown";
}

export const isStringUnion = (s) => {
  const b = Array.isArray(s?.anyOf) ? s.anyOf : Array.isArray(s?.oneOf) ? s.oneOf : null;
  return Boolean(b?.length && b.every((x) => x?.type === "string"));
};
const schemaTypeLabel = (s) =>
  !s || typeof s !== "object"
    ? "json"
    : s.const !== undefined
      ? JSON.stringify(s.const)
      : Array.isArray(s.enum)
        ? s.enum.join("|")
        : isStringUnion(s)
          ? "string"
          : s.type === "array"
            ? `${schemaTypeLabel(s.items)}[]`
            : s.type || "json";
const listChildren = (node, pad, ex) =>
  [...node.children.entries()]
    .filter(([n]) => !ex?.has(n))
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(
      ([n, c]) =>
        `  ${n.padEnd(pad)} ${c.op ? c.op.description : [...c.children.keys()].sort().join(", ")}`,
    );
const formatGroupHelp = (m, p, n) =>
  [
    `Usage: ${m.bin} ${p.join(" ")} <subcommand> [options]`,
    "",
    "Subcommands:",
    ...listChildren(n, 26),
  ].join("\n");

const formatRootHelp = (m, pkg, tree, cmds, pwAuth) => {
  const app = listChildren(tree, 22, new Set([...BUILTIN_COMMANDS, ...Object.keys(cmds)])),
    custom = Object.entries(cmds).map(([n, c]) =>
      `  ${(c.usage || n).padEnd(22)} ${c.summary || ""}`.trimEnd(),
    );
  return [
    `${m.name} CLI (${pkg.version})`,
    "",
    `Usage: ${m.bin} <command> [options]`,
    "",
    "Built-in commands:",
    ...custom,
    `  login [status]         Sign in via browser, --${pwAuth === "email" ? "email <email>" : "username <name>"}, or check status`,
    "  logout                 Revoke the saved CLI session",
    "  whoami                 Show the currently signed-in account",
    "  keys <action>          Manage personal API keys (create, list, revoke)",
    "  telemetry [on|off]     Manage anonymous CLI analytics and crash reporting",
    "  update                 Check for and install the latest CLI version",
    "  help [command...]      Show help for a command",
    ...(app.length ? ["", "App commands:", ...app] : []),
    "",
    "Global options:",
    "  --origin <url>         Override the API origin URL",
    "  --no-update            Skip automatic update check",
    "  -v, --version          Print CLI version",
    "  -h, --help             Show help",
  ].join("\n");
};

const formatOperationHelp = (m, pathParts, op) => {
  const props = op.inputSchema?.properties || {},
    req = new Set(op.inputSchema?.required || []),
    entries = Object.entries(props);
  return [
    op.description,
    "",
    `Usage: ${m.bin} ${pathParts.join(" ")} [options]`,
    `Endpoint: ${op.method} /api/${op.path}`,
    ...(entries.length || op.destructive
      ? [
          "",
          "Options:",
          ...entries.map(([k, s]) =>
            `  ${`--${toKebab(k)} <${schemaTypeLabel(s)}>`.padEnd(32)}${req.has(k) ? " (required)" : ""}${s?.description ? ` ${s.description}` : ""}`.trimEnd(),
          ),
          ...(op.destructive
            ? [`  ${"--yes".padEnd(32)} Confirm destructive operation (required)`]
            : []),
        ]
      : []),
    "",
    "Input options:",
    `  ${"--json <object>".padEnd(32)} Pass JSON arguments directly`,
    `  ${"--input <json|->".padEnd(32)} Pass JSON arguments or '-' to read stdin`,
  ].join("\n");
};

function coerceScalar(raw, schema, flag) {
  if (!schema || typeof schema !== "object") {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (schema.const !== undefined) {
    const v = typeof schema.const === "string" ? raw : JSON.parse(raw);
    if (v !== schema.const)
      throw new Error(`Invalid value for ${flag}: expected ${JSON.stringify(schema.const)}.`);
    return v;
  }
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.includes(raw))
      throw new Error(`Invalid value for ${flag}: choose from ${schema.enum.join(", ")}.`);
    return raw;
  }
  if (schema.type === "string" || isStringUnion(schema)) return raw;
  if (schema.type === "number" || schema.type === "integer") {
    const n = Number(raw);
    if (!Number.isFinite(n) || !raw.trim())
      throw new Error(`Invalid number for ${flag}: "${raw}".`);
    if (schema.type === "integer" && !Number.isInteger(n))
      throw new Error(`Expected an integer for ${flag}: "${raw}".`);
    return n;
  }
  if (schema.type === "boolean") {
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    throw new Error(`Invalid boolean for ${flag}: "${raw}". Use true or false.`);
  }
  if (schema.type === "array") {
    const trimmed = raw.trim(),
      item = schema.items,
      isPrim =
        item &&
        (["string", "number", "integer"].includes(item.type) ||
          item.const !== undefined ||
          Array.isArray(item.enum));
    if (!trimmed.startsWith("[") && isPrim)
      return trimmed ? trimmed.split(",").map((v) => coerceScalar(v.trim(), item, flag)) : [];
    let p;
    try {
      p = JSON.parse(trimmed);
    } catch {
      throw new Error(`Invalid JSON array for ${flag}.`);
    }
    if (!Array.isArray(p)) throw new Error(`Expected a JSON array for ${flag}.`);
    return p;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Expected valid JSON for ${flag}.`);
  }
}

async function parseOperationArgs(op, tokens) {
  const props = op.inputSchema?.properties || {},
    map = new Map(
      Object.keys(props).flatMap((k) => [
        [`--${toKebab(k)}`, k],
        [`--${k}`, k],
      ]),
    ),
    flags = {};
  let baseJson = {},
    confirmed = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--yes") {
      confirmed = true;
      continue;
    }
    const eq = t.indexOf("="),
      name = eq > 0 ? t.slice(0, eq) : t;
    if (name === "--json" || name === "--input") {
      const raw = eq > 0 ? t.slice(eq + 1) : tokens[++i];
      if (raw === undefined) throw new Error(`Option ${name} requires a value.`);
      let p;
      try {
        p = JSON.parse(name === "--input" && raw === "-" ? await text(process.stdin) : raw);
      } catch {
        throw new Error(`Invalid JSON passed to ${name}.`);
      }
      if (!p || typeof p !== "object" || Array.isArray(p))
        throw new Error(`Option ${name} expects a JSON object.`);
      baseJson = { ...baseJson, ...p };
      continue;
    }
    if (!t.startsWith("--"))
      throw new Error(`Unexpected argument "${t}". Use --help to see options.`);
    if (t.startsWith("--no-")) {
      const p = map.get(`--${t.slice(5)}`);
      if (p && props[p]?.type === "boolean") {
        flags[p] = false;
        continue;
      }
    }
    const prop = map.get(name);
    if (!prop) throw new Error(`Unknown option "${name}". Use --help to see available options.`);
    const schema = props[prop];
    if (schema?.type === "boolean") {
      flags[prop] =
        eq > 0
          ? coerceScalar(t.slice(eq + 1), schema, name)
          : tokens[i + 1] === "true" || tokens[i + 1] === "false"
            ? tokens[++i] === "true"
            : true;
      continue;
    }
    const raw = eq > 0 ? t.slice(eq + 1) : tokens[++i];
    if (raw === undefined) throw new Error(`Option ${name} requires a value.`);
    const c = coerceScalar(raw, schema, name);
    flags[prop] =
      schema?.type === "array" && Array.isArray(flags[prop]) ? [...flags[prop], ...c] : c;
  }
  const merged = { ...baseJson, ...flags };
  for (const k of op.inputSchema?.required || [])
    if (merged[k] === undefined) throw new Error(`Missing required option --${toKebab(k)}.`);
  if (op.destructive && !confirmed)
    throw new Error("This operation is destructive. Re-run with --yes to confirm.");
  return merged;
}

export async function callOperation(origin, op, args, authOpts, timeoutMs = 60_000) {
  let { apiKey, managed } = await resolveApiKey(origin, authOpts);
  const optedOut = isCliTelemetryOptedOut(authOpts?.env, null, authOpts?.scheme || authOpts?.bin);
  const send = async (token) => {
    const url = new URL(`/api/${op.path}`, origin),
      headers = {
        Authorization: `Bearer ${token}`,
        "X-Disposabl-Platform": "cli",
        ...(authOpts?.bin
          ? { "User-Agent": `${authOpts.bin}-cli/${authOpts.version || "0.0.0"}` }
          : {}),
        ...(optedOut ? { "X-Disposabl-Telemetry": "off" } : {}),
      },
      init = {
        method: op.method,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      };
    if (op.method === "GET") {
      if (Object.keys(args).length) url.searchParams.set("args", JSON.stringify(args));
    } else {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(args);
    }
    const response = await fetch(url, init);
    return { response, body: await response.json().catch(() => undefined) };
  };
  let { response, body } = await send(apiKey);
  if (
    managed &&
    (response.status === 401 || (response.status === 403 && body?.error === "Insufficient scope"))
  ) {
    try {
      apiKey = await rotateCliApiKey(origin, authOpts);
    } catch (err) {
      if (response.status === 401)
        throw new Error(`Session is no longer valid. Run \`${authOpts.bin} login\`.`, {
          cause: err,
        });
      throw err;
    }
    ({ response, body } = await send(apiKey));
  }
  if (response.status === 401 && managed)
    throw new Error(`Session is no longer valid. Run \`${authOpts.bin} login\`.`);
  if (!response.ok || body === undefined)
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : `Request to /api/${op.path} failed (HTTP ${response.status}).`,
    );
  return body;
}

export function parseSimpleFlags(tokens, allowed) {
  const out = {};
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i],
      eq = t.indexOf("="),
      name = eq > 0 ? t.slice(0, eq) : t,
      spec = allowed[name];
    if (!spec) throw new Error(`Unknown option "${name}".`);
    if (spec === "boolean") {
      if (eq > 0) {
        const raw = t.slice(eq + 1);
        if (raw !== "true" && raw !== "false")
          throw new Error(`Invalid boolean for ${name}: "${raw}". Use true or false.`);
        out[name] = raw === "true";
      } else {
        out[name] = true;
      }
    } else {
      const v = eq > 0 ? t.slice(eq + 1) : tokens[++i];
      if (v === undefined) throw new Error(`Option ${name} requires a value.`);
      out[name] = v;
    }
  }
  return out;
}

function extractAccountLabel(account) {
  if (!account || typeof account !== "object") return "";
  const candidate =
    account.label ||
    account.email ||
    account.username ||
    account.name ||
    account.user?.label ||
    account.user?.email ||
    account.user?.username ||
    account.user?.name ||
    account.userId ||
    account.id;
  return typeof candidate === "string" ? candidate.trim() : "";
}

function parseTimeoutMs(raw) {
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  const secs = Number(trimmed);
  if (!trimmed || !Number.isFinite(secs) || secs <= 0)
    throw new Error(`Invalid value for --timeout: "${raw}". Expected positive seconds.`);
  return Math.round(secs * 1000);
}

export async function runCli({
  manifest: rawManifest,
  pkg,
  pkgDir,
  entryPath,
  argv,
  env = process.env,
  commands = {},
  passwordAuth = "username",
  cloudOrigin: explicitCloudOrigin,
}) {
  const m = normalizeManifest(rawManifest),
    { origin: flagOrigin, help, version, rest } = extractGlobalFlags(argv),
    tree = buildTree(m.operations || []);
  const getOrigin = () => resolveOrigin({ flagOrigin, manifest: m, pkg, pkgDir, env });
  const getAuthOpts = (origin) => ({
    scheme: m.scheme,
    bin: m.bin,
    name: m.name,
    version: pkg?.version,
    env,
    cloudOrigin: resolveCloudOrigin({ origin, manifest: m, pkg, pkgDir, env }),
  });
  if (version) return console.log(pkg.version);
  if (!rest.length || (rest[0] === "help" && rest.length === 1))
    return console.log(formatRootHelp(m, pkg, tree, commands, passwordAuth));
  const tokens = rest[0] === "help" ? rest.slice(1) : rest,
    showHelp = help || rest[0] === "help",
    [first, ...tail] = tokens;
  if (Object.hasOwn(commands, first)) {
    const callApi = (path, method, args, timeoutMs = 150_000) => {
      const origin = getOrigin();
      return callOperation(origin, { path, method }, args, getAuthOpts(origin), timeoutMs);
    };
    return commands[first].run({
      bin: m.bin,
      tail,
      showHelp,
      callApi,
      callOperation,
      getOrigin,
      getAuthOpts,
      output,
      manifest: m,
      env,
    });
  }
  if (first === "login") {
    const byEmail = passwordAuth === "email";
    if (tail[0] === "status") {
      if (showHelp)
        return console.log(
          [
            `Usage: ${m.bin} login status [--json]`,
            "",
            "Check whether the CLI is currently signed in (exits 0 when signed in, 1 when signed out).",
            "",
            "Options:",
            "  --json                 Print machine-readable JSON status",
          ].join("\n"),
        );
      const wantsJson = tail.slice(1).some((t) => t === "--json" || t === "--json=true");
      let opts;
      try {
        opts = parseSimpleFlags(tail.slice(1), { "--json": "boolean" });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (wantsJson) {
          process.exitCode = 1;
          return output({ signedIn: false, reason: "invalid_arguments", message });
        }
        throw err;
      }
      let origin, authOpts;
      try {
        origin = getOrigin();
        authOpts = getAuthOpts(origin);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (opts["--json"]) {
          process.exitCode = 1;
          return output({
            signedIn: false,
            ...(origin ? { origin } : {}),
            reason:
              origin || !/Missing API origin/i.test(message) ? "invalid_config" : "missing_origin",
            message,
          });
        }
        throw err;
      }
      const status = await loginStatus(origin, {
        ...authOpts,
        whoamiOp: findWhoamiOperation(m.operations),
        callOp: callOperation,
      });
      if (!status.signedIn) process.exitCode = 1;
      if (opts["--json"]) return output(status);
      if (status.signedIn) {
        const label = extractAccountLabel(status.account);
        const suffix = status.authMethod === "apiKey" ? " (via API key)" : "";
        return console.log(`Signed in to ${status.origin}${label ? ` as ${label}` : ""}${suffix}.`);
      }
      return console.log(status.message);
    }
    if (showHelp)
      return console.log(
        [
          `Usage: ${m.bin} login [options]`,
          `       ${m.bin} login status [--json]`,
          "",
          `Sign in via a one-click approval link on any device (default) or with --${byEmail ? "email" : "username"} and a password.`,
          "",
          "Subcommands:",
          "  status [--json]        Check whether the CLI is currently signed in",
          "",
          "Options:",
          `  --${(byEmail ? "email <email>" : "username <name>").padEnd(20)} Sign in with a password`,
          "  --no-browser           Print the approval link without opening a local browser",
          "  --start                Start a login request and print the one-click URL as JSON",
          "  --wait                 Wait for a pending --start login to be approved",
          "  --timeout <seconds>    Limit how long to wait for approval",
        ].join("\n"),
      );
    if (tail[0] && !tail[0].startsWith("-"))
      throw new Error(
        `Unknown login subcommand "${tail[0]}". Use \`${m.bin} login status\` or run \`${m.bin} login --help\`.`,
      );
    const opts = parseSimpleFlags(tail, {
      ...(byEmail ? { "--email": "string" } : {}),
      "--username": "string",
      "--no-browser": "boolean",
      "--start": "boolean",
      "--wait": "boolean",
      "--timeout": "string",
    });
    const id = byEmail ? opts["--email"] || opts["--username"] : opts["--username"];
    if (opts["--start"] && opts["--wait"]) throw new Error("Cannot combine --start and --wait.");
    if ((opts["--start"] || opts["--wait"]) && id)
      throw new Error("Cannot combine --start or --wait with password login.");
    if (opts["--start"] && opts["--timeout"] !== undefined)
      throw new Error("Cannot combine --start with --timeout.");
    if (id && opts["--timeout"] !== undefined)
      throw new Error("Cannot combine --timeout with password login.");
    const timeoutMs = parseTimeoutMs(opts["--timeout"]);
    const origin = getOrigin(),
      authOpts = getAuthOpts(origin);
    if (id) {
      return output(
        await loginPassword(origin, id, {
          ...authOpts,
          passwordField: byEmail ? "email" : "username",
        }),
      );
    }
    if (opts["--start"]) return output(await startBrowserLogin(origin, authOpts));
    if (opts["--wait"])
      return output(
        await waitBrowserLogin(origin, {
          ...authOpts,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        }),
      );
    return output(
      await loginBrowser(origin, {
        ...authOpts,
        openBrowser: !opts["--no-browser"],
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      }),
    );
  }
  if (first === "telemetry") {
    let origin;
    let cloudOrigin = explicitCloudOrigin;
    try {
      origin = getOrigin();
    } catch {
      origin = undefined;
    }
    if (!cloudOrigin) {
      try {
        cloudOrigin = resolveCloudOrigin({ origin, manifest: m, pkg, pkgDir, env });
      } catch {
        cloudOrigin =
          m.defaultCloudOrigin ||
          (typeof pkg?.disposabl?.cloudOrigin === "string" ? pkg.disposabl.cloudOrigin : undefined);
      }
    }
    return runTelemetryCommand({
      bin: m.bin,
      scheme: m.scheme,
      tail,
      showHelp,
      output,
      env,
      origin,
      cloudOrigin,
    });
  }
  if (first === "logout" || first === "whoami" || first === "update") {
    const desc = {
      logout: "Revoke the saved CLI session and API key.",
      whoami: "Display the currently authenticated account.",
      update: "Check for and install the latest CLI version.",
    };
    if (showHelp) return console.log(`Usage: ${m.bin} ${first}\n\n${desc[first]}`);
    if (tail.length) throw new Error(`Unexpected argument "${tail[0]}".`);
    if (first === "update")
      return output(await runExplicitUpdate({ pkg, pkgDir, entryPath, bin: m.bin, env }));
    const origin = getOrigin(),
      authOpts = getAuthOpts(origin);
    if (first === "logout") return output(await logout(origin, authOpts));
    const op = findWhoamiOperation(m.operations);
    return output(
      op
        ? await callOperation(origin, op, {}, authOpts)
        : await convexRpc(
            origin,
            "query",
            "auth:account",
            {},
            await sessionToken(origin, authOpts),
            authOpts.cloudOrigin,
          ),
    );
  }
  if (first === "keys") {
    if (showHelp || !tail.length)
      return console.log(
        `Usage: ${m.bin} keys <create|list|revoke> [options]\n\nSubcommands:\n  create --name <name> [--scopes <csv>]   Create a personal API key\n  list                                    List personal API keys\n  revoke --id <id>                        Revoke a personal API key`,
      );
    const [sub, ...subArgs] = tail,
      origin = getOrigin(),
      authOpts = getAuthOpts(origin);
    if (sub === "create") {
      const o = parseSimpleFlags(subArgs, { "--name": "string", "--scopes": "string" });
      if (!o["--name"]) throw new Error("Missing required option --name.");
      return output(
        await keysRpc(
          origin,
          "action",
          "createApiKey",
          {
            name: o["--name"],
            ...(o["--scopes"] && {
              scopes: o["--scopes"]
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            }),
          },
          authOpts,
        ),
      );
    }
    if (sub === "list") {
      if (subArgs.length) throw new Error(`Unexpected argument "${subArgs[0]}".`);
      return output(
        (await keysRpc(origin, "query", "listConnections", {}, authOpts)).filter(
          (g) => g.kind === "apiKey",
        ),
      );
    }
    if (sub === "revoke") {
      const o = parseSimpleFlags(subArgs, { "--id": "string" });
      if (!o["--id"]) throw new Error("Missing required option --id.");
      return output(
        await keysRpc(origin, "mutation", "revokeConnection", { id: o["--id"] }, authOpts),
      );
    }
    throw new Error(`Unknown keys subcommand "${sub}". Choose create, list or revoke.`);
  }
  let node = tree,
    idx = 0;
  const matched = [];
  while (idx < tokens.length && !tokens[idx].startsWith("-")) {
    const next = node.children.has(tokens[idx]) ? tokens[idx] : node.aliases.get(tokens[idx]);
    if (!next) break;
    node = node.children.get(next);
    matched.push(next);
    idx++;
  }
  if (!matched.length)
    throw new Error(`Unknown command "${first}". Run \`${m.bin} --help\` for available commands.`);
  const rem = tokens.slice(idx);
  if (showHelp)
    return console.log(
      node.op ? formatOperationHelp(m, matched, node.op) : formatGroupHelp(m, matched, node),
    );
  if (!node.op) {
    if (rem.length && !rem[0].startsWith("-"))
      throw new Error(
        `Unknown subcommand "${rem[0]}" for "${matched.join(" ")}". Run \`${m.bin} ${matched.join(" ")} --help\`.`,
      );
    return console.log(formatGroupHelp(m, matched, node));
  }
  const origin = getOrigin();
  output(
    await callOperation(
      origin,
      node.op,
      await parseOperationArgs(node.op, rem),
      getAuthOpts(origin),
    ),
  );
}
