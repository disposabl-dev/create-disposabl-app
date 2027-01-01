#!/usr/bin/env node
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openHttpUrl } from "../cli/auth.mjs";
import { buildLiveSnapshot, runCanvasInteract, runCanvasSync } from "./capture.mjs";
import { normalizeRoutePath, routeToScreenId, TARGET_SPECS } from "./planner.mjs";
import { startCanvasBoardServer } from "./server.mjs";
import {
  addComment,
  clearInstance,
  DEFAULT_SESSION_ID,
  deleteComment,
  deterministicCanvasPort,
  ensureCanvasDirs,
  formatCommentsPrompt,
  readComments,
  readInstance,
  resolveCanvasPaths,
  SIGNED_IN_SESSION_ID,
  updateComment,
} from "./store.mjs";

export const CANVAS_HELP = (bin = "disposabl-kit") => `Usage: ${bin} canvas [command] [options]

Worktree-aware Disposabl Canvas — Web + Mobile Web (+ native macOS screenshots on Apple Silicon Macs), auto-connecting cloud mobile simulators.

Commands:
  open (default)           Start Canvas board and open in browser
  status                   Inspect local board, screens, frame paths, and open comments
  sync                     Capture/refresh frames (scope with --route, --target, --theme)
  view                     Control the running board view (target, theme, route, live mode)
  interact                 Drive and test a screen (clicks, fills, assertions, errors, screenshot)
  comments [add|edit|resolve|reopen|delete]
                           Read, prompt, or manage comments (user & agent parity)
  stop                     Stop the running Canvas board for this worktree

Options:
  --app <id>               Override appId (inferred from disposabl.json)
  --dev-port <port>        Attach to an already running local dev server
  --dev-url <url>          Attach to a custom dev server URL
  --port <port>            Board HTTP port (deterministic per worktree by default)
  --route <path>           Route(s) to sync, control, test, or comment on (repeatable / comma-list)
  --target <id>            Target(s): web-desktop|web-mobile|macos|ios|ios-duo|android
  --theme <mode>           Theme(s): light|dark
  --orientation <mode>     Orientation(s): portrait|landscape|closed|open|laptop
  --session <id>           Session: signed-out|signed-in
  --steps <json>           JSON array of interaction steps for \`interact\`
  --tool <browse|comment>  Active board tool for \`view\`
  --live / --no-live       Enter or exit live interactive mode for \`view\`
  --x <0..1> --y <0..1>    Comment pin coordinates for \`comments add\`
  --state <label>          Interaction state label for \`comments add\` (e.g. "Dropdown open")
  --connect                Connect cloud mobile sandbox if stopped during \`open\`/\`sync\`/\`interact\`
  --auto-mobile            Opt in to auto-booting a stopped cloud mobile sandbox on \`open\` (off by default)
  --fresh                  Bypass frame cache and recapture frames
  --rebuild                Force a fresh native macOS .app build
  --no-open                Do not open browser tab automatically
  -d, --detach             Start the Canvas board in the background and exit once healthy
  --open / --prompt        Filter open comments / output AI fix prompt
  --json                   Output machine-readable JSON`;

const VALUE_FLAGS = new Set([
  "--app",
  "--dev-port",
  "--dev-url",
  "--port",
  "--route",
  "--body",
  "--selector",
  "--label",
  "--source",
  "--source-file",
  "--author",
  "--note",
  "--target",
  "--theme",
  "--orientation",
  "--session",
  "--steps",
  "--tool",
  "--state",
  "--x",
  "--y",
]);

function expandEqualsArgs(argv) {
  const out = [];
  for (const raw of argv) {
    const eq = raw.indexOf("=");
    if (eq > 0 && VALUE_FLAGS.has(raw.slice(0, eq))) {
      out.push(raw.slice(0, eq), raw.slice(eq + 1));
    } else {
      out.push(raw);
    }
  }
  return out;
}

function pushCsv(arr, raw) {
  for (const part of String(raw || "").split(",")) {
    const trimmed = part.trim();
    if (trimmed) arr.push(trimmed);
  }
}

function parseUnitCoord(raw, flag) {
  if (raw === undefined || raw === "") {
    throw new Error(`Missing value for ${flag}; expected a number between 0 and 1.`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error(`Invalid ${flag} "${raw}"; expected a number between 0 and 1.`);
  }
  return n;
}

function parsePortValue(raw, flag) {
  if (raw === undefined || !/^\d+$/.test(String(raw))) {
    throw new Error(`Invalid ${flag} "${raw}".`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid ${flag} "${raw}".`);
  }
  return n;
}

export function parseCanvasArgs(argv = []) {
  const args = expandEqualsArgs(argv);
  const opts = {
    command: "open",
    appId: null,
    devPort: null,
    devUrl: null,
    port: undefined,
    fresh: false,
    rebuild: false,
    noOpen: false,
    detach: false,
    json: false,
    openOnly: false,
    prompt: false,
    connect: false,
    autoMobile: false,
    route: "/",
    routes: [],
    hasRoute: false,
    body: null,
    selector: null,
    label: null,
    sourceLocation: null,
    sourceFile: null,
    author: "agent",
    note: null,
    target: "web-desktop",
    targets: [],
    hasTarget: false,
    theme: "dark",
    themes: [],
    hasTheme: false,
    orientation: null,
    orientations: [],
    hasOrientation: false,
    sessionId: null,
    stepsRaw: null,
    tool: null,
    live: null,
    interactionState: null,
    xPct: null,
    yPct: null,
    positional: [],
    help: false,
  };
  const SUBS = new Set(["open", "status", "sync", "view", "interact", "comments", "stop"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") {
      opts.help = true;
    } else if (a === "--fresh") opts.fresh = true;
    else if (a === "--rebuild") opts.rebuild = true;
    else if (a === "--no-open") opts.noOpen = true;
    else if (a === "--detach" || a === "-d") opts.detach = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--open") opts.openOnly = true;
    else if (a === "--prompt") opts.prompt = true;
    else if (a === "--connect") opts.connect = true;
    else if (a === "--auto-mobile") opts.autoMobile = true;
    else if (a === "--live") opts.live = true;
    else if (a === "--no-live") opts.live = false;
    else if (a === "--app") opts.appId = args[++i];
    else if (a === "--dev-port") opts.devPort = parsePortValue(args[++i], "--dev-port");
    else if (a === "--dev-url") opts.devUrl = args[++i];
    else if (a === "--port") opts.port = parsePortValue(args[++i], "--port");
    else if (a === "--route") {
      const v = args[++i];
      opts.route = v;
      opts.hasRoute = true;
      pushCsv(opts.routes, v);
    } else if (a === "--body") opts.body = args[++i];
    else if (a === "--selector") opts.selector = args[++i];
    else if (a === "--label") opts.label = args[++i];
    else if (a === "--source") opts.sourceLocation = args[++i];
    else if (a === "--source-file") opts.sourceFile = args[++i];
    else if (a === "--author") opts.author = args[++i];
    else if (a === "--note") opts.note = args[++i];
    else if (a === "--target") {
      const v = args[++i];
      opts.target = v;
      opts.hasTarget = true;
      pushCsv(opts.targets, v);
    } else if (a === "--theme") {
      const v = args[++i];
      opts.theme = v;
      opts.hasTheme = true;
      pushCsv(opts.themes, v);
    } else if (a === "--orientation") {
      const v = args[++i];
      opts.orientation = v;
      opts.hasOrientation = true;
      pushCsv(opts.orientations, v);
    } else if (a === "--session") opts.sessionId = args[++i];
    else if (a === "--steps") opts.stepsRaw = args[++i];
    else if (a === "--tool") opts.tool = args[++i];
    else if (a === "--state") opts.interactionState = args[++i];
    else if (a === "--x") opts.xPct = parseUnitCoord(args[++i], "--x");
    else if (a === "--y") opts.yPct = parseUnitCoord(args[++i], "--y");
    else if (!a.startsWith("-")) {
      if (opts.command === "open" && opts.positional.length === 0 && SUBS.has(a)) {
        opts.command = a;
      } else {
        opts.positional.push(a);
      }
    }
  }
  return opts;
}

export function openUrlInBrowser(url) {
  openHttpUrl(url);
}

async function probeRunning(inst) {
  if (!inst?.url) return false;
  try {
    const res = await fetch(`${inst.url}/api/health`, { signal: AbortSignal.timeout(900) });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    if (!data || data.ok !== true) return false;
    if (inst.pid && data.pid !== inst.pid) return false;
    if (inst.appId && data.appId !== inst.appId) return false;
    return true;
  } catch {
    return false;
  }
}

async function stopExistingBoard(inst, isAborted = () => false) {
  if (!inst?.pid || inst.pid === process.pid || isAborted()) return;
  if (!(await probeRunning(inst))) return;
  try {
    process.kill(inst.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  const stopDeadline = Date.now() + 5_000;
  while (Date.now() < stopDeadline && !isAborted() && (await probeRunning(inst))) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!isAborted() && (await probeRunning(inst))) {
    try {
      process.kill(inst.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
    const killDeadline = Date.now() + 1_000;
    while (Date.now() < killDeadline && !isAborted() && (await probeRunning(inst))) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function boardApiRequest(inst, method, pathname, body = undefined, timeoutMs = 120_000) {
  const headers = {
    ...(inst.authToken ? { "X-Canvas-Token": inst.authToken } : {}),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  };
  const res = await fetch(`${inst.url}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Canvas board ${pathname} failed (HTTP ${res.status}).`);
  }
  return data;
}

export function canReuseBoard(inst, opts) {
  if (!inst) return false;
  if (opts.devUrl) return false;
  if (opts.devPort && inst.devPort !== opts.devPort) return false;
  return true;
}

export function canReuseOpenBoard(inst, opts) {
  if (!inst) return false;
  if (opts.devUrl && inst.devUrl !== opts.devUrl) return false;
  if (opts.devPort && (inst.devUrl || inst.devPort !== opts.devPort)) return false;
  if (opts.port && inst.port !== opts.port) return false;
  return true;
}

export async function runCanvasCommand(
  argv = process.argv.slice(2),
  { bin = "disposabl-kit", cwd = process.cwd() } = {},
) {
  const opts = parseCanvasArgs(argv);
  if (opts.help) {
    console.log(CANVAS_HELP(bin));
    return 0;
  }
  const paths = resolveCanvasPaths(opts.appId, cwd);

  if (opts.command === "stop") {
    const inst = readInstance(paths);
    if (inst?.pid) {
      try {
        process.kill(inst.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
    clearInstance(paths);
    console.log(opts.json ? JSON.stringify({ ok: true }) : "Disposabl Canvas stopped.");
    return 0;
  }

  if (opts.command === "status") {
    const inst = readInstance(paths);
    const running = Boolean(inst && (await probeRunning(inst)));
    if (running) {
      const state = await boardApiRequest(inst, "GET", "/api/state", undefined, 15_000);
      const out = {
        running: true,
        url: inst.url,
        pid: inst.pid,
        devUrl: state.devUrl,
        view: state.view,
        sandbox: state.sandbox,
        snapshot: state.snapshot,
        comments: state.comments,
        syncing: state.syncing,
        syncError: state.syncError,
      };
      if (opts.json) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        const openCount = (state.comments || []).filter((c) => c.status !== "resolved").length;
        console.log(
          `Disposabl Canvas running at ${inst.url} (${state.snapshot.appName} · ${state.snapshot.branch})`,
        );
        console.log(
          `  Screens: ${state.snapshot.screens.length} · Open comments: ${openCount} · Objects: ${state.snapshot.objectsDir}`,
        );
      }
      return 0;
    }
    const snapshot = buildLiveSnapshot(paths);
    const comments = readComments(paths);
    const out = { running: false, url: null, snapshot, comments };
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      const openCount = comments.filter((c) => c.status !== "resolved").length;
      console.log(
        `Disposabl Canvas stopped (${snapshot.appName} · ${snapshot.branch}) · Screens: ${snapshot.screens.length} · Open comments: ${openCount}`,
      );
    }
    return 0;
  }

  if (opts.command === "view") {
    const inst = readInstance(paths);
    if (!inst || !(await probeRunning(inst))) {
      throw new Error(
        `No running Disposabl Canvas board for this worktree. Start it with \`${bin} canvas open --no-open --detach\`.`,
      );
    }
    const payload = {
      ...(opts.hasTarget ? { target: opts.targets[0] || opts.target } : {}),
      ...(opts.hasTheme ? { theme: opts.themes[0] || opts.theme } : {}),
      ...(opts.hasOrientation ? { orientation: opts.orientations[0] || opts.orientation } : {}),
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts.tool ? { tool: opts.tool } : {}),
      ...(opts.hasRoute ? { route: opts.routes[0] || opts.route } : {}),
      ...(opts.live !== null ? { live: opts.live } : {}),
    };
    const res = await boardApiRequest(inst, "POST", "/api/view", payload, 15_000);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      const v = res.view;
      const parts = [v.target, v.theme, v.orientation, v.route].filter(Boolean);
      console.log(
        `Canvas view updated → ${parts.join(" · ") || "no change"}${v.live === true ? " (live)" : v.live === false ? " (exit live)" : ""}`,
      );
    }
    return 0;
  }

  if (opts.command === "interact") {
    let steps = [];
    if (opts.stepsRaw !== null) {
      try {
        steps = JSON.parse(opts.stepsRaw);
      } catch {
        throw new Error("Invalid --steps JSON; expected a JSON array of step objects.");
      }
      if (!Array.isArray(steps)) {
        throw new Error("Invalid --steps JSON; expected a JSON array of step objects.");
      }
    }
    const route = normalizeRoutePath(opts.routes[0] || opts.route);
    const target = opts.targets[0] || opts.target;
    const theme = opts.themes[0] || opts.theme;
    const orientation = opts.orientations[0] || opts.orientation || undefined;
    const sessionId = opts.sessionId || DEFAULT_SESSION_ID;
    const inst = readInstance(paths);
    let result;
    if (canReuseBoard(inst, opts) && (await probeRunning(inst))) {
      result = await boardApiRequest(
        inst,
        "POST",
        "/api/interact",
        {
          route,
          target,
          theme,
          orientation,
          sessionId,
          steps,
          connectSandbox: Boolean(opts.connect || opts.autoMobile),
        },
        180_000,
      );
    } else {
      result = await runCanvasInteract(paths, {
        route,
        target,
        theme,
        orientation,
        sessionId,
        steps,
        connectSandbox: Boolean(opts.connect || opts.autoMobile),
        devPort: opts.devPort,
        devUrl: opts.devUrl,
      });
    }
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `${result.ok ? "PASS" : "FAIL"} ${result.target} ${result.route || result.slotId || ""} (${result.theme}/${result.orientation}) → ${result.framePath}`,
      );
    }
    return result.ok ? 0 : 1;
  }

  if (opts.command === "comments") {
    const sub = opts.positional[0];
    if (sub === "add") {
      if (
        opts.sessionId &&
        opts.sessionId !== DEFAULT_SESSION_ID &&
        opts.sessionId !== SIGNED_IN_SESSION_ID
      ) {
        throw new Error(
          `Invalid --session "${opts.sessionId}". Expected "signed-out" or "signed-in".`,
        );
      }
      const route = normalizeRoutePath(opts.route);
      const payload = {
        screenId: routeToScreenId(route),
        route,
        body: opts.body || opts.positional.slice(1).join(" "),
        selector: opts.selector,
        label: opts.label,
        sourceFile: opts.sourceFile,
        sourceLocation: opts.sourceLocation,
        ...(opts.interactionState ? { interactionState: opts.interactionState } : {}),
        author: opts.author,
        target: opts.target,
        theme: opts.theme,
        ...(opts.orientation ? { orientation: opts.orientation } : {}),
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
        ...(opts.xPct !== null ? { xPct: opts.xPct } : {}),
        ...(opts.yPct !== null ? { yPct: opts.yPct } : {}),
      };
      const c = addComment(paths, payload);
      console.log(opts.json ? JSON.stringify(c, null, 2) : `Added comment ${c.id} on ${c.route}`);
      return 0;
    }
    if (sub === "edit") {
      const id = opts.positional[1];
      const c = updateComment(paths, id, { body: opts.body || opts.positional.slice(2).join(" ") });
      if (!c) throw new Error(`Comment "${id}" not found.`);
      console.log(opts.json ? JSON.stringify(c, null, 2) : `Updated comment ${c.id}`);
      return 0;
    }
    if (sub === "resolve" || sub === "reopen") {
      const id = opts.positional[1];
      const c = updateComment(paths, id, {
        status: sub === "resolve" ? "resolved" : "open",
        ...(opts.note !== null ? { resolutionNote: opts.note } : {}),
      });
      if (!c) throw new Error(`Comment "${id}" not found.`);
      console.log(
        opts.json
          ? JSON.stringify(c, null, 2)
          : `${sub === "resolve" ? "Resolved" : "Reopened"} ${c.id}`,
      );
      return 0;
    }
    if (sub === "delete") {
      const id = opts.positional[1];
      if (!deleteComment(paths, id)) throw new Error(`Comment "${id}" not found.`);
      console.log(opts.json ? JSON.stringify({ ok: true, id }) : `Deleted comment ${id}`);
      return 0;
    }
    const all = readComments(paths);
    const list = opts.openOnly ? all.filter((c) => c.status !== "resolved") : all;
    if (opts.prompt) {
      console.log(formatCommentsPrompt(list, { appName: paths.appId, openOnly: opts.openOnly }));
      return 0;
    }
    if (opts.json) {
      console.log(JSON.stringify(list, null, 2));
      return 0;
    }
    if (!list.length) {
      console.log("No Canvas comments.");
      return 0;
    }
    for (const c of list) {
      console.log(`[${c.status}] ${c.id} ${c.route} (${c.author}): ${c.body}`);
    }
    return 0;
  }

  if (opts.command === "sync") {
    const routes = opts.routes.length ? opts.routes.map((r) => normalizeRoutePath(r)) : undefined;
    const targets = opts.targets.length ? opts.targets : undefined;
    const themes = opts.themes.length ? opts.themes : undefined;
    const orientations = opts.orientations.length ? opts.orientations : undefined;
    const sessionId = opts.sessionId || DEFAULT_SESSION_ID;
    const inst = readInstance(paths);
    let snap;
    if (canReuseBoard(inst, opts) && (await probeRunning(inst))) {
      if (opts.connect || opts.autoMobile) {
        await boardApiRequest(
          inst,
          "POST",
          "/api/sandbox/connect",
          { allowLogin: false, ...(themes?.[0] ? { theme: themes[0] } : {}) },
          240_000,
        );
      }
      const res = await boardApiRequest(
        inst,
        "POST",
        "/api/sync",
        {
          fresh: opts.fresh,
          ...(opts.rebuild ? { rebuild: true } : {}),
          ...(routes ? { routes } : {}),
          ...(targets ? { targets } : {}),
          ...(themes ? { themes } : {}),
          ...(orientations ? { orientations } : {}),
          sessionId,
        },
        240_000,
      );
      snap = res.snapshot;
    } else {
      snap = await runCanvasSync(paths, {
        devPort: opts.devPort,
        devUrl: opts.devUrl,
        fresh: opts.fresh,
        rebuild: opts.rebuild,
        routes,
        targets,
        themes,
        orientations,
        sessionId,
        attachSandbox: true,
        connectSandbox: Boolean(opts.connect || opts.autoMobile),
      });
    }
    const includesPeach = !targets || targets.some((t) => TARGET_SPECS[t]?.engine === "peach");
    const rootRoute = snap.screens[0]?.route ?? null;
    const outputSnap =
      routes && routes.length
        ? {
            ...snap,
            screens: snap.screens.filter(
              (s) => routes.includes(s.route) || (includesPeach && s.route === rootRoute),
            ),
          }
        : snap;
    console.log(
      opts.json
        ? JSON.stringify(outputSnap, null, 2)
        : `Synced ${outputSnap.screens.length} screen${outputSnap.screens.length === 1 ? "" : "s"} for ${outputSnap.appName}.`,
    );
    return 0;
  }

  const autoMobile = Boolean(
    opts.connect || opts.autoMobile || process.env.DISPOSABL_CANVAS_AUTO_MOBILE === "1",
  );

  // Default: `open` — reuse existing healthy board for this worktree or start a new one
  const existing = readInstance(paths);
  const existingRunning = Boolean(existing && (await probeRunning(existing)));
  if (existingRunning && canReuseOpenBoard(existing, opts)) {
    if (opts.connect || opts.autoMobile) {
      await boardApiRequest(
        existing,
        "POST",
        "/api/sandbox/connect",
        { allowLogin: false },
        240_000,
      ).catch(() => {});
    }
    await boardApiRequest(
      existing,
      "POST",
      "/api/sync",
      { all: true, background: true },
      1500,
    ).catch(() => {});
    console.log(
      opts.json
        ? JSON.stringify({
            ok: true,
            url: existing.url,
            pid: existing.pid,
            reused: true,
            detached: opts.detach,
          })
        : `Disposabl Canvas running at ${existing.url}`,
    );
    if (!opts.noOpen && !process.env.CI) openUrlInBrowser(existing.url);
    return 0;
  }

  // Stop an existing board BEFORE starting the replacement only when the replacement targets
  // the exact same port (explicit `--port` or the worktree's deterministic default port) so the
  // port is freed without URL drift. Otherwise start and verify the replacement first so a failed
  // launch (e.g. EADDRINUSE on another port) leaves the working board intact.
  const targetPort = opts.port ?? deterministicCanvasPort(paths.worktreeRoot, paths.appId);
  const replaceSamePort = Boolean(existingRunning && targetPort === existing.port);

  if (opts.detach) {
    // Open the log file and assemble args BEFORE retiring any running board so a preparation error
    // (e.g. EACCES on board.log) never tears down a healthy board.
    ensureCanvasDirs(paths);
    const logPath = join(paths.appRoot, "board.log");
    const logFd = openSync(logPath, "a", 0o600);
    const childArgs = [fileURLToPath(import.meta.url), "open", "--no-open"];
    if (opts.appId) childArgs.push("--app", opts.appId);
    if (opts.devPort) childArgs.push("--dev-port", String(opts.devPort));
    if (opts.devUrl) childArgs.push("--dev-url", opts.devUrl);
    if (opts.port) childArgs.push("--port", String(opts.port));
    if (autoMobile) childArgs.push("--auto-mobile");

    let child;
    try {
      if (replaceSamePort) {
        await stopExistingBoard(existing);
        if (readInstance(paths)?.pid === existing.pid) clearInstance(paths);
      }
      child = spawn(process.execPath, childArgs, {
        cwd,
        detached: true,
        stdio: ["ignore", logFd, logFd],
        windowsHide: true,
      });
    } finally {
      closeSync(logFd);
    }

    let childExited = false;
    let childExitCode = null;
    let spawnErr = null;
    child.once("error", (err) => {
      spawnErr = err;
      childExited = true;
    });
    child.once("exit", (code) => {
      childExited = true;
      childExitCode = code;
    });
    child.unref();

    const readLogTail = () => {
      try {
        if (!existsSync(logPath)) return "";
        return readFileSync(logPath, "utf8").trim().split("\n").slice(-8).join("\n");
      } catch {
        return "";
      }
    };

    const deadline = Date.now() + 20_000;
    let readyInst = null;
    while (Date.now() < deadline) {
      if (spawnErr) break;
      const inst = readInstance(paths);
      const matchesChild =
        inst &&
        (inst.pid === child.pid ||
          (childExited && childExitCode === 0 && canReuseOpenBoard(inst, opts)));
      if (matchesChild && (await probeRunning(inst))) {
        readyInst = inst;
        break;
      }
      if (childExited) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    child.removeAllListeners();

    if (spawnErr) {
      throw new Error(
        `Failed to spawn detached Disposabl Canvas board: ${spawnErr instanceof Error ? spawnErr.message : String(spawnErr)}`,
      );
    }
    if (!readyInst) {
      if (!childExited && child.pid) {
        try {
          process.kill(child.pid, "SIGTERM");
        } catch {
          /* ignore */
        }
      }
      const tail = readLogTail();
      throw new Error(
        `Detached Disposabl Canvas board did not become ready${childExited ? ` (exited ${childExitCode ?? "unknown"})` : " within 20s"}.${tail ? `\n${tail}` : ""}`,
      );
    }

    // Replacement is live; ensure any superseded board finishes shutting down before returning
    if (existingRunning && !replaceSamePort && existing.pid !== readyInst.pid) {
      await stopExistingBoard(existing);
    }

    console.log(
      opts.json
        ? JSON.stringify({
            ok: true,
            url: readyInst.url,
            pid: readyInst.pid,
            reused: readyInst.pid !== child.pid,
            detached: true,
            logPath,
          })
        : `Disposabl Canvas running at ${readyInst.url} (pid ${readyInst.pid}, detached · logs: ${logPath})`,
    );
    if (!opts.noOpen && !process.env.CI) openUrlInBrowser(readyInst.url);
    return 0;
  }

  if (replaceSamePort) {
    await stopExistingBoard(existing);
    if (readInstance(paths)?.pid === existing.pid) clearInstance(paths);
  }

  const board = await startCanvasBoardServer(paths, {
    port: opts.port,
    devPort: opts.devPort,
    devUrl: opts.devUrl,
    autoMobile,
  });
  let shutdownRequested = false;
  let resolveShutdown = null;
  const shutdownDone = new Promise((r) => {
    resolveShutdown = r;
  });
  const shutdown = () => {
    shutdownRequested = true;
    void board.close().finally(() => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      resolveShutdown?.();
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  if (existingRunning && !replaceSamePort && existing.pid !== process.pid && !shutdownRequested) {
    await stopExistingBoard(existing, () => shutdownRequested);
  }
  if (shutdownRequested) {
    await shutdownDone;
    return 0;
  }
  console.log(`Disposabl Canvas running at ${board.url}`);
  if (!opts.noOpen && !process.env.CI) openUrlInBrowser(board.url);

  await shutdownDone;
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  const wantsJson = process.argv.slice(2).includes("--json");
  runCanvasCommand().then(
    (code) => process.exit(code ?? 0),
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (wantsJson) {
        console.log(JSON.stringify({ ok: false, error: msg }));
      } else {
        console.error(msg);
      }
      process.exit(1);
    },
  );
}
