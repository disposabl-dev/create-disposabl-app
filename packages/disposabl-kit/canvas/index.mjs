#!/usr/bin/env node
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runCanvasSync } from "./capture.mjs";
import { routeToScreenId } from "./planner.mjs";
import { startCanvasBoardServer } from "./server.mjs";
import {
  addComment,
  clearInstance,
  deleteComment,
  formatCommentsPrompt,
  readComments,
  readInstance,
  resolveCanvasPaths,
  updateComment,
} from "./store.mjs";

export const CANVAS_HELP = (bin = "disposabl-kit") => `Usage: ${bin} canvas [command] [options]

Worktree-aware Disposabl Canvas — Web + Mobile Web locally, auto-connecting cloud mobile simulators.

Commands:
  open (default)           Start Canvas board and open in browser
  sync                     Capture/refresh frames headlessly
  comments [add|edit|resolve|reopen|delete]
                           Read, prompt, or manage comments (user & agent parity)
  stop                     Stop the running Canvas board for this worktree

Options:
  --app <id>               Override appId (inferred from disposabl.json)
  --dev-port <port>        Attach to an already running local dev server
  --dev-url <url>          Attach to a custom dev server URL
  --port <port>            Board HTTP port (deterministic per worktree by default)
  --fresh                  Bypass cache and recapture frames
  --no-open                Do not open browser tab automatically
  --target <id>            Target for comments (web-desktop|web-mobile|ios|ios-duo|android)
  --theme <mode>           Theme for comments (light|dark)
  --orientation <mode>     Orientation for comments (portrait|landscape|closed|open)
  --open / --prompt        Filter open comments / output AI fix prompt
  --json                   Output machine-readable JSON`;

export function parseCanvasArgs(argv = []) {
  const opts = {
    command: "open",
    appId: null,
    devPort: null,
    devUrl: null,
    port: undefined,
    fresh: false,
    noOpen: false,
    json: false,
    openOnly: false,
    prompt: false,
    route: "/",
    body: null,
    selector: null,
    label: null,
    sourceLocation: null,
    author: "agent",
    note: null,
    target: "web-desktop",
    theme: "dark",
    orientation: null,
    positional: [],
    help: false,
  };
  const SUBS = new Set(["open", "sync", "comments", "stop"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      opts.help = true;
    } else if (a === "--fresh") opts.fresh = true;
    else if (a === "--no-open") opts.noOpen = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--open") opts.openOnly = true;
    else if (a === "--prompt") opts.prompt = true;
    else if (a === "--app") opts.appId = argv[++i];
    else if (a === "--dev-port") opts.devPort = Number(argv[++i]);
    else if (a === "--dev-url") opts.devUrl = argv[++i];
    else if (a === "--port") opts.port = Number(argv[++i]);
    else if (a === "--route") opts.route = argv[++i];
    else if (a === "--body") opts.body = argv[++i];
    else if (a === "--selector") opts.selector = argv[++i];
    else if (a === "--label") opts.label = argv[++i];
    else if (a === "--source") opts.sourceLocation = argv[++i];
    else if (a === "--author") opts.author = argv[++i];
    else if (a === "--note") opts.note = argv[++i];
    else if (a === "--target") opts.target = argv[++i];
    else if (a === "--theme") opts.theme = argv[++i];
    else if (a === "--orientation") opts.orientation = argv[++i];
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
  try {
    const [cmd, ...args] =
      process.platform === "darwin"
        ? ["open", url]
        : process.platform === "win32"
          ? ["cmd", "/c", "start", "", url]
          : ["xdg-open", url];
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* ignore headless environments */
  }
}

async function probeRunning(inst) {
  if (!inst?.url) return false;
  try {
    const res = await fetch(`${inst.url}/api/health`, { signal: AbortSignal.timeout(900) });
    return res.ok;
  } catch {
    return false;
  }
}

async function callRunningBoard(inst, path, method, body) {
  if (!inst?.url) return null;
  try {
    const res = await fetch(`${inst.url}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(inst.authToken ? { Authorization: `Bearer ${inst.authToken}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(4000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } catch (err) {
    if (
      err?.name === "TimeoutError" ||
      /fetch failed|ECONNREFUSED/i.test(String(err?.message || ""))
    ) {
      return null;
    }
    throw err;
  }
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

  if (opts.command === "comments") {
    const sub = opts.positional[0];
    const runningInst = readInstance(paths);
    const live = runningInst && (await probeRunning(runningInst)) ? runningInst : null;
    if (sub === "add") {
      const payload = {
        screenId: routeToScreenId(opts.route),
        route: opts.route,
        body: opts.body || opts.positional.slice(1).join(" "),
        selector: opts.selector,
        label: opts.label,
        sourceLocation: opts.sourceLocation,
        author: opts.author,
        target: opts.target,
        theme: opts.theme,
        ...(opts.orientation ? { orientation: opts.orientation } : {}),
      };
      const remote = live ? await callRunningBoard(live, "/api/comments", "POST", payload) : null;
      const c = remote?.comment ?? addComment(paths, payload);
      console.log(opts.json ? JSON.stringify(c, null, 2) : `Added comment ${c.id} on ${c.route}`);
      return 0;
    }
    if (sub === "edit") {
      const id = opts.positional[1];
      const patch = { body: opts.body || opts.positional.slice(2).join(" ") };
      const remote = live
        ? await callRunningBoard(live, `/api/comments/${encodeURIComponent(id)}`, "PATCH", patch)
        : null;
      const c = remote?.comment ?? updateComment(paths, id, patch);
      if (!c) throw new Error(`Comment "${id}" not found.`);
      console.log(opts.json ? JSON.stringify(c, null, 2) : `Updated comment ${c.id}`);
      return 0;
    }
    if (sub === "resolve" || sub === "reopen") {
      const id = opts.positional[1];
      const patch = {
        status: sub === "resolve" ? "resolved" : "open",
        ...(opts.note !== null ? { resolutionNote: opts.note } : {}),
      };
      const remote = live
        ? await callRunningBoard(live, `/api/comments/${encodeURIComponent(id)}`, "PATCH", patch)
        : null;
      const c = remote?.comment ?? updateComment(paths, id, patch);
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
      const remote = live
        ? await callRunningBoard(live, `/api/comments/${encodeURIComponent(id)}`, "DELETE")
        : null;
      if (!remote && !deleteComment(paths, id)) throw new Error(`Comment "${id}" not found.`);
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
    const snap = await runCanvasSync(paths, {
      devPort: opts.devPort,
      devUrl: opts.devUrl,
      fresh: opts.fresh,
    });
    console.log(
      opts.json
        ? JSON.stringify(snap, null, 2)
        : `Synced ${snap.screens.length} screen${snap.screens.length === 1 ? "" : "s"} for ${snap.appName}.`,
    );
    return 0;
  }

  // Default: `open` — reuse existing healthy board for this worktree or start a new one
  const existing = readInstance(paths);
  if (
    existing &&
    (await probeRunning(existing)) &&
    (!opts.devPort || existing.devPort === opts.devPort)
  ) {
    console.log(`Disposabl Canvas running at ${existing.url}`);
    if (!opts.noOpen && !process.env.CI) openUrlInBrowser(existing.url);
    return 0;
  }

  const board = await startCanvasBoardServer(paths, {
    port: opts.port,
    devPort: opts.devPort,
    devUrl: opts.devUrl,
  });
  console.log(`Disposabl Canvas running at ${board.url}`);
  if (!opts.noOpen && !process.env.CI) openUrlInBrowser(board.url);

  await new Promise((resolve) => {
    const shutdown = () => {
      void board.close().finally(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCanvasCommand().then(
    (code) => process.exit(code ?? 0),
    (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
