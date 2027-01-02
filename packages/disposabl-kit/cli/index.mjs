import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCliAnalytics, readSavedSessionUserId, sanitizeCliError } from "./analytics.mjs";
import { resolveCloudOrigin, resolveOrigin } from "./auth.mjs";
import {
  BUILTIN_COMMANDS,
  extractGlobalFlags,
  loadManifest,
  resolveTelemetryCommandName,
  runCli,
} from "./commands.mjs";
import { BG_UPDATE_ARG, maybeSelfUpdate } from "./update.mjs";

export * from "./analytics.mjs";
export * from "./auth.mjs";
export * from "./commands.mjs";
export * from "./dev.mjs";
export * from "./update.mjs";

function findPackageDir(startDir) {
  for (let dir = startDir, i = 0; i < 4; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return startDir;
}

function fallbackBinName(pkg) {
  if (typeof pkg?.bin === "string") return pkg.name?.split("/").pop() || "disposabl";
  if (pkg?.bin && typeof pkg.bin === "object") {
    const first = Object.keys(pkg.bin)[0];
    if (first) return first;
  }
  return "disposabl";
}

function tryResolveCliOrigins({ flagOrigin, manifest, pkg, pkgDir, env }) {
  try {
    const origin = resolveOrigin({ flagOrigin, manifest, pkg, pkgDir, env });
    const cloudOrigin = resolveCloudOrigin({ origin, manifest, pkg, pkgDir, env });
    return { origin, cloudOrigin };
  } catch {
    const cloudOrigin =
      manifest.defaultCloudOrigin ||
      (typeof pkg?.disposabl?.cloudOrigin === "string" ? pkg.disposabl.cloudOrigin : undefined);
    return { origin: undefined, cloudOrigin };
  }
}

export async function runCliMain(entryUrl, options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const isBgUpdate = argv[0] === BG_UPDATE_ARG && env.DISPOSABL_BG_UPDATE === "1";
  const resolvedEntry =
    options.entryPath ?? (entryUrl.startsWith("file:") ? fileURLToPath(entryUrl) : entryUrl);
  const pkgDir = options.pkgDir ?? findPackageDir(dirname(resolvedEntry));

  if (isBgUpdate) {
    try {
      const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
      let bin = options.manifest?.bin;
      if (!bin) {
        try {
          bin = loadManifest(pkgDir).bin;
        } catch {
          bin = fallbackBinName(pkg);
        }
      }
      const u = await maybeSelfUpdate({
        pkg,
        pkgDir,
        entryPath: resolvedEntry,
        bin,
        argv,
        env,
        flags: {},
        cacheOnly: false,
      });
      if (u.updated) process.exit(u.exitCode ?? 0);
      process.exit(0);
    } catch {
      process.exit(0);
    }
  }

  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const manifest = options.manifest ?? loadManifest(pkgDir);

  let parsedFlags = null;
  try {
    parsedFlags = extractGlobalFlags(argv);
  } catch {
    /* flag parse errors will be handled in the main try block */
  }
  const { origin, cloudOrigin } = tryResolveCliOrigins({
    flagOrigin: parsedFlags?.origin,
    manifest,
    pkg,
    pkgDir,
    env,
  });

  const skipDiscovery = Boolean(
    parsedFlags &&
      (parsedFlags.version ||
        parsedFlags.help ||
        !parsedFlags.rest.length ||
        parsedFlags.rest[0] === "help" ||
        parsedFlags.rest[0] === "telemetry"),
  );

  const analytics = createCliAnalytics({
    scheme: manifest.scheme,
    bin: manifest.bin,
    version: pkg.version,
    projectToken: options.posthogProjectToken,
    host: options.posthogHost,
    origin,
    cloudOrigin: options.cloudOrigin ?? cloudOrigin,
    skipRemoteDiscovery: skipDiscovery,
    env,
  });

  const resolvedScheme = manifest.scheme || manifest.bin;
  const savedUserId = readSavedSessionUserId(origin, resolvedScheme, env);
  if (!skipDiscovery) {
    if (savedUserId && analytics.enabled) {
      analytics.identify(savedUserId);
    } else if (!savedUserId) {
      analytics.resetIdentity();
    }
  }
  const syncPostCommandIdentity = () => {
    if (skipDiscovery) return;
    const nextUserId = readSavedSessionUserId(origin, resolvedScheme, env);
    if (!nextUserId) {
      analytics.resetIdentity();
    } else if (nextUserId !== savedUserId && analytics.enabled) {
      analytics.identify(nextUserId);
    }
  };

  const toKebab = (s) =>
    s
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
      .toLowerCase();
  const knownCommands = new Set(BUILTIN_COMMANDS);
  const knownOptions = new Set(["--input", "--timeout", "--name", "--id", "--email", "--password"]);
  if (options.commands && typeof options.commands === "object") {
    for (const k of Object.keys(options.commands)) knownCommands.add(k);
  }
  for (const op of manifest.operations || []) {
    if (typeof op?.path === "string") {
      for (const seg of op.path.split("/")) {
        if (seg) knownCommands.add(seg);
      }
    }
    const props = op?.inputSchema?.properties;
    if (props && typeof props === "object") {
      for (const [k, schema] of Object.entries(props)) {
        const kebab = toKebab(k);
        knownOptions.add(`--${k}`);
        knownOptions.add(`--${kebab}`);
        if (schema?.type === "boolean") {
          knownOptions.add(`--no-${kebab}`);
        }
      }
    }
  }

  const startedAt = Date.now();
  let commandName = "help";
  // Use uncaughtExceptionMonitor so Node's default crash logging and non-zero exit stay intact.
  const onUncaught = (err) => {
    analytics.captureException(sanitizeCliError(err, argv, knownCommands, knownOptions), {
      cli_command: commandName,
      mechanism: "uncaughtException",
    });
  };
  const onUnhandled = (reason) => {
    analytics.captureException(sanitizeCliError(reason, argv, knownCommands, knownOptions), {
      cli_command: commandName,
      mechanism: "unhandledRejection",
    });
    console.error(reason instanceof Error ? reason.stack || reason.message : String(reason));
    process.exitCode = 1;
    void analytics.shutdown(300).finally(() => process.exit(1));
  };
  const attachedCrashListeners = !skipDiscovery && analytics.configured;
  if (attachedCrashListeners) {
    process.on("uncaughtExceptionMonitor", onUncaught);
    process.on("unhandledRejection", onUnhandled);
  }

  let span = null;
  try {
    const flags = extractGlobalFlags(argv);
    commandName = resolveTelemetryCommandName(flags, manifest, options.commands);
    const shouldTrackCommand =
      analytics.enabled &&
      commandName !== "help" &&
      commandName !== "version" &&
      flags.rest[0] !== "telemetry";
    if (shouldTrackCommand) {
      span = analytics.startSpan(`cli:${commandName}`, {
        attributes: { "cli.command": commandName, "cli.bin": manifest.bin },
      });
    }
    if (flags.rest[0] !== "update") {
      const u = await maybeSelfUpdate({
        pkg,
        pkgDir,
        entryPath: resolvedEntry,
        bin: manifest.bin,
        argv,
        env,
        flags,
        cacheOnly: Boolean(flags.version || flags.help || flags.rest[0] === "help"),
      });
      if (u.updated) process.exit(u.exitCode ?? 0);
    }
    await runCli({ ...options, manifest, pkg, pkgDir, entryPath: resolvedEntry, argv, env });
    syncPostCommandIdentity();
    if (shouldTrackCommand) {
      const durationMs = Date.now() - startedAt;
      const exitCode = typeof process.exitCode === "number" ? process.exitCode : 0;
      analytics.capture(exitCode === 0 ? "cli_command_succeeded" : "cli_command_failed", {
        cli_command: commandName,
        cli_exit_code: exitCode,
        duration_ms: durationMs,
      });
      analytics.count("cli.command.count", 1, {
        command: commandName,
        status: exitCode === 0 ? "ok" : "error",
      });
      analytics.histogram("cli.command.duration_ms", durationMs, {
        command: commandName,
      });
    }
    span?.end();
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    syncPostCommandIdentity();
    const safeErr = sanitizeCliError(err, argv, knownCommands, knownOptions);
    if (analytics.enabled) {
      analytics.capture("cli_command_failed", {
        cli_command: commandName,
        cli_exit_code: 1,
        duration_ms: durationMs,
      });
      analytics.captureException(safeErr, {
        cli_command: commandName,
        duration_ms: durationMs,
      });
      analytics.count("cli.command.count", 1, {
        command: commandName,
        status: "exception",
      });
    }
    span?.recordException?.(safeErr);
    span?.end();
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    if (attachedCrashListeners) {
      process.off("uncaughtExceptionMonitor", onUncaught);
      process.off("unhandledRejection", onUnhandled);
    }
    if (analytics.enabled) {
      await analytics.shutdown(analytics.configured ? 800 : 1_200);
    }
  }
}
