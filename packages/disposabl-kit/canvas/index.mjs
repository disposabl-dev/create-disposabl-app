#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildLiveSnapshot,
  captureSessionLogin,
  listCanvasSessions,
  runCanvasSync,
} from "./capture.mjs";
import { findAppDir, readDisposablConfig } from "./planner.mjs";
import { isSandboxEnvironment } from "./sandbox.mjs";
import { startCanvasBoardServer } from "./server.mjs";
import {
  addComment,
  clearInstance,
  DEFAULT_SESSION_ID,
  DEFAULT_SIGNED_IN_SESSION_ID,
  deleteComment,
  deleteSession,
  deterministicCanvasPort,
  findWorktreeRoot,
  formatCommentsPrompt,
  isValidAppId,
  isValidSessionId,
  makeVariantKey,
  readComments,
  readInstance,
  resolveCanvasPaths,
  sanitizeSessionId,
  updateCommentStatus,
} from "./store.mjs";

export const CANVAS_SUBCOMMANDS = new Set([
  "open",
  "sync",
  "status",
  "comments",
  "login",
  "users",
  "sessions",
  "stop",
]);

export const CANVAS_HELP = (
  bin = "disposabl-kit",
) => `Usage: ${bin} canvas [appId] [command] [options]

Worktree-aware, repo-local Disposabl Canvas (powered by @disposabl/kit).
Runs Web & Web (Mobile) locally everywhere with automatic Signed out / Signed in views,
and connects to your Disposabl account sandbox on demand for iPhone, iPhone Duo, and Android.

Commands:
  ${bin} canvas                       Start (or attach to) the local Canvas board
  ${bin} canvas sync                  Sync screens & variants (--user <id|all> for signed-in roles)
  ${bin} canvas login [role]          Provision or sign in a worktree user/role (--auto-create)
  ${bin} canvas users                 List user/role profiles (--delete <id> to remove custom roles)
  ${bin} canvas status                Show instance status, worktree branch, and cache summary
  ${bin} canvas comments              List open comments (--prompt for AI-ready fix checklist)
  ${bin} canvas comments add          Add a code-linked comment (--route, --body, --selector, --author agent)
  ${bin} canvas comments edit <id>    Edit a comment body (--body "<text>")
  ${bin} canvas comments delete <id>  Delete a comment pin
  ${bin} canvas comments resolve <id> Mark a comment pin resolved (--note "<fix summary>")
  ${bin} canvas comments reopen <id>  Reopen a resolved comment pin
  ${bin} canvas stop                  Stop the running Canvas board for this worktree

Options:
  --app <appId>               Explicit appId override
  --dir <path>                App repository / worktree directory (default: current git worktree)
  --host <host>               Bind host (default: 127.0.0.1 locally, 0.0.0.0 in sandbox)
  --port <port>               Canvas UI port (default: deterministic per appId + worktree)
  --dev-port <port>           Attach to an already-running \`one dev\` server port
  --dev-url <url>             Attach to an existing preview/dev URL
  --targets <csv>             Filter targets (web, web-desktop, web-mobile, ios, ios-duo, android)
  --theme <light|dark>        Sync a specific theme (default: system theme, or both with --all)
  --orientation <val>         Sync portrait, landscape, or iPhone Duo closed/book/laptop
  --user <id|all>             Sync as a user/role id (default: signed-out; "all" syncs every user)
  --role <role>               Role label for \`canvas login\` (e.g. Admin, Editor, Viewer)
  --email <email>             Optional email label for \`canvas login\`
  --login-url <path>          Login route for \`canvas login\` (default: auto-detected /sign-in)
  --auto-create               With \`canvas login\`: auto-provision a fresh test account headlessly
  --headless                  With \`canvas login\`: capture session headlessly from a dev-login URL
  --delete <id>               With \`canvas users\`: remove a saved custom user/role session
  --all                       Sync all unlocked platforms, themes, and orientations upfront
  --routes <csv>              Filter routes (e.g. /,/sign-in)
  --workers <n>               Override concurrent capture workers (default: auto for CPU/RAM)
  --fresh                     Ignore shared object cache and re-capture planned frames
  --no-sync                   Start the board without auto-capturing on load
  --no-open                   Do not auto-open the browser
  --open                      With \`comments\`: show only open comments
  --prompt                    With \`comments\`: format open comments as an AI fix prompt
  --json                      Print machine-readable JSON output
`;

const splitCsv = (raw) =>
  raw
    ? raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;

function sanitizeInferredAppId(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^@[^/]+\//, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 128);
  return isValidAppId(cleaned) ? cleaned : "app";
}

export function inferAppId(worktreeRoot, invocationDir = null) {
  const appDir = findAppDir(worktreeRoot, invocationDir);
  const { config } = readDisposablConfig(worktreeRoot, appDir);
  if (typeof config?.name === "string" && config.name.trim()) {
    return sanitizeInferredAppId(config.name.toLowerCase());
  }
  if (typeof config?.id === "string" && config.id.trim()) {
    return sanitizeInferredAppId(config.id);
  }
  for (const pkgPath of [join(appDir, "package.json"), join(worktreeRoot, "package.json")]) {
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (typeof pkg?.name === "string" && pkg.name.trim()) {
        return sanitizeInferredAppId(pkg.name);
      }
    } catch {
      /* ignore */
    }
  }
  return sanitizeInferredAppId(basename(appDir || worktreeRoot));
}

export function detectSystemTheme() {
  if (process.platform === "darwin") {
    try {
      const out = execFileSync("defaults", ["read", "-g", "AppleInterfaceStyle"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return out.toLowerCase() === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  }
  return "light";
}

export function parseCanvasArgs(tail, cwd = process.cwd()) {
  const args = [...tail];
  let explicitApp = null;
  let dir = null;
  let host = process.env.DISPOSABL_CANVAS_HOST || null;
  let port =
    process.env.DISPOSABL_CANVAS_PORT && /^\d+$/.test(process.env.DISPOSABL_CANVAS_PORT)
      ? Number(process.env.DISPOSABL_CANVAS_PORT)
      : null;
  let devPort = null;
  let devUrl = null;
  let targets = null;
  let themes = null;
  let orientations = null;
  let users = null;
  let role = null;
  let email = null;
  let loginUrl = null;
  let headless = false;
  let autoCreate = false;
  let deleteUser = null;
  let all = false;
  let routes = null;
  let workers = null;
  let fresh = false;
  let noSync = false;
  let noOpen = false;
  let onlyOpen = false;
  let prompt = false;
  let json = false;
  let commentBody = null;
  let commentRoute = null;
  let commentSelector = null;
  let commentLabel = null;
  let commentAuthor = null;
  let commentNote = null;
  let commentX = null;
  let commentY = null;
  let commentState = null;
  const positional = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const readVal = (flag) => {
      if (a.includes("=")) return a.slice(a.indexOf("=") + 1);
      const next = args[++i];
      if (next === undefined) throw new Error(`Option ${flag} requires a value.`);
      return next;
    };
    if (a === "--fresh") fresh = true;
    else if (a === "--all") all = true;
    else if (a === "--headless") headless = true;
    else if (a === "--auto-create") autoCreate = true;
    else if (a === "--no-sync") noSync = true;
    else if (a === "--no-open") noOpen = true;
    else if (a === "--open") onlyOpen = true;
    else if (a === "--prompt") prompt = true;
    else if (a === "--json") json = true;
    else if (a === "--app" || a.startsWith("--app=")) explicitApp = readVal("--app");
    else if (a === "--dir" || a.startsWith("--dir=")) dir = readVal("--dir");
    else if (a === "--host" || a.startsWith("--host=")) host = readVal("--host");
    else if (a === "--port" || a.startsWith("--port=")) port = Number(readVal("--port"));
    else if (a === "--dev-port" || a.startsWith("--dev-port=")) {
      devPort = Number(readVal("--dev-port"));
    } else if (a === "--dev-url" || a.startsWith("--dev-url=")) devUrl = readVal("--dev-url");
    else if (a === "--targets" || a.startsWith("--targets=")) {
      targets = splitCsv(readVal("--targets"));
    } else if (a === "--target" || a.startsWith("--target=")) {
      targets = splitCsv(readVal("--target"));
    } else if (a === "--theme" || a.startsWith("--theme=")) themes = splitCsv(readVal("--theme"));
    else if (a === "--orientation" || a.startsWith("--orientation=")) {
      orientations = splitCsv(readVal("--orientation"));
    } else if (a === "--user" || a.startsWith("--user=")) users = splitCsv(readVal("--user"));
    else if (a === "--role" || a.startsWith("--role=")) role = readVal("--role");
    else if (a === "--email" || a.startsWith("--email=")) email = readVal("--email");
    else if (a === "--login-url" || a.startsWith("--login-url=")) loginUrl = readVal("--login-url");
    else if (a === "--delete" || a.startsWith("--delete=")) deleteUser = readVal("--delete");
    else if (a === "--routes" || a.startsWith("--routes=")) routes = splitCsv(readVal("--routes"));
    else if (a === "--route" || a.startsWith("--route=")) commentRoute = readVal("--route");
    else if (a === "--body" || a.startsWith("--body=")) commentBody = readVal("--body");
    else if (a === "--selector" || a.startsWith("--selector="))
      commentSelector = readVal("--selector");
    else if (a === "--label" || a.startsWith("--label=")) commentLabel = readVal("--label");
    else if (a === "--author" || a.startsWith("--author=")) commentAuthor = readVal("--author");
    else if (a === "--note" || a.startsWith("--note=")) commentNote = readVal("--note");
    else if (a === "--state" || a.startsWith("--state=")) commentState = readVal("--state");
    else if (a === "--x" || a.startsWith("--x=")) commentX = Number(readVal("--x"));
    else if (a === "--y" || a.startsWith("--y=")) commentY = Number(readVal("--y"));
    else if (a === "--workers" || a.startsWith("--workers=")) {
      workers = Number(readVal("--workers"));
    } else if (a.startsWith("-")) throw new Error(`Unknown option "${a}".`);
    else positional.push(a);
  }

  const worktreeRoot = dir ? resolve(cwd, dir) : findWorktreeRoot(cwd);
  const invocationDir = dir ? resolve(cwd, dir) : resolve(cwd);

  let appId = explicitApp;
  let subcommand = "open";
  let rest = [];

  if (explicitApp !== null) {
    if (positional[0]) {
      if (!CANVAS_SUBCOMMANDS.has(positional[0])) {
        throw new Error(
          `Unknown canvas subcommand "${positional[0]}". Expected one of: ${[...CANVAS_SUBCOMMANDS].join(", ")}.`,
        );
      }
      subcommand = positional[0];
      rest = positional.slice(1);
    }
  } else if (positional.length === 0) {
    appId = inferAppId(worktreeRoot, invocationDir);
  } else if (
    positional.length >= 2 &&
    CANVAS_SUBCOMMANDS.has(positional[0]) &&
    CANVAS_SUBCOMMANDS.has(positional[1])
  ) {
    appId = positional[0];
    subcommand = positional[1];
    rest = positional.slice(2);
  } else if (CANVAS_SUBCOMMANDS.has(positional[0])) {
    appId = inferAppId(worktreeRoot, invocationDir);
    subcommand = positional[0];
    rest = positional.slice(1);
  } else {
    appId = positional[0];
    subcommand = positional[1] ?? "open";
    rest = positional.slice(2);
    if (!CANVAS_SUBCOMMANDS.has(subcommand)) {
      throw new Error(
        `Unknown canvas subcommand "${subcommand}". Expected one of: ${[...CANVAS_SUBCOMMANDS].join(", ")}.`,
      );
    }
  }

  if (themes) {
    const normalizedThemes = [];
    for (const raw of themes) {
      const t = raw.toLowerCase();
      if (t !== "light" && t !== "dark") {
        throw new Error(`Invalid --theme "${raw}". Expected light or dark.`);
      }
      if (!normalizedThemes.includes(t)) normalizedThemes.push(t);
    }
    themes = normalizedThemes;
  }

  if (orientations) {
    const ORIENT_ALIASES = {
      p: "portrait",
      portrait: "portrait",
      l: "landscape",
      landscape: "landscape",
      closed: "closed",
      book: "book",
      laptop: "laptop",
    };
    const normalizedOrient = [];
    for (const raw of orientations) {
      const mapped = ORIENT_ALIASES[raw.toLowerCase()];
      if (!mapped) {
        throw new Error(
          `Invalid --orientation "${raw}". Expected portrait (p), landscape (l), closed, book, or laptop.`,
        );
      }
      if (!normalizedOrient.includes(mapped)) normalizedOrient.push(mapped);
    }
    orientations = normalizedOrient;
  }

  if (!isValidAppId(appId)) {
    throw new Error(
      `Invalid appId "${appId}". Usage: disposabl-kit canvas [appId] [open|sync|status|comments|stop]`,
    );
  }

  if (port !== null && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw new Error(`Invalid --port "${port}". Expected an integer between 1024 and 65535.`);
  }
  if (devPort !== null && (!Number.isInteger(devPort) || devPort < 1 || devPort > 65535)) {
    throw new Error(`Invalid --dev-port "${devPort}".`);
  }
  if (workers !== null && (!Number.isInteger(workers) || workers < 1 || workers > 16)) {
    throw new Error(`Invalid --workers "${workers}". Expected an integer between 1 and 16.`);
  }

  const paths = resolveCanvasPaths(appId, worktreeRoot, invocationDir);
  return {
    appId,
    subcommand,
    rest,
    host: host || (isSandboxEnvironment() ? "0.0.0.0" : "127.0.0.1"),
    port: port ?? deterministicCanvasPort(appId, paths.worktreeRoot),
    strictPort: port !== null,
    devPort,
    devUrl,
    targets,
    themes,
    orientations,
    users,
    role,
    email,
    loginUrl,
    headless,
    autoCreate,
    deleteUser,
    all,
    routes,
    workers,
    fresh,
    noSync,
    noOpen,
    onlyOpen,
    prompt,
    json,
    commentBody,
    commentRoute,
    commentSelector,
    commentLabel,
    commentAuthor,
    commentNote,
    commentX,
    commentY,
    commentState,
    paths,
  };
}

const LOOPBACK_URL_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d{1,5})\/?$/;

async function probeRunningInstance(paths) {
  const inst = readInstance(paths);
  const port = Number(inst?.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  const safeUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await fetch(`${safeUrl}/health`, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return null;
    const data = await res.json();
    if (
      data?.ok === true &&
      data.appId === paths.appId &&
      data.worktreeRoot === paths.worktreeRoot
    ) {
      return { ...inst, port, url: safeUrl, health: data };
    }
    return null;
  } catch {
    return null;
  }
}

export function openBrowser(url) {
  if (typeof url !== "string" || !LOOPBACK_URL_RE.test(url)) return false;
  try {
    let child;
    if (process.platform === "darwin") {
      child = spawn("open", [url], { stdio: "ignore", detached: true });
    } else if (process.platform === "win32") {
      child = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
        stdio: "ignore",
        detached: true,
      });
    } else {
      child = spawn("xdg-open", [url], { stdio: "ignore", detached: true });
    }
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function withAsyncInstanceLock(lockPath, fn, timeoutMs = 8000) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = openSync(lockPath, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      closeSync(fd);
      acquired = true;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const meta = JSON.parse(readFileSync(lockPath, "utf8"));
        let alive = false;
        if (Number.isInteger(meta?.pid) && meta.pid > 0) {
          try {
            process.kill(meta.pid, 0);
            alive = true;
          } catch (e) {
            alive = e?.code === "EPERM";
          }
        }
        if (!alive || Date.now() - Number(meta?.at || 0) > 60_000) {
          rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        rmSync(lockPath, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for instance lock ${lockPath}`);
      }
      await new Promise((r) => setTimeout(r, 40));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lockPath, { force: true });
  }
}

export async function runCanvasCommand({ tail, bin = "disposabl-kit" }) {
  if (tail.includes("-h") || tail.includes("--help") || tail[0] === "help") {
    console.log(CANVAS_HELP(bin));
    return;
  }

  const parsed = parseCanvasArgs(tail);
  const { appId, subcommand, rest, paths, json } = parsed;

  if (subcommand === "stop") {
    const running = await probeRunningInstance(paths);
    if (!running) {
      clearInstance(paths);
      if (json) console.log(JSON.stringify({ ok: true, appId, stopped: false }));
      else console.log(`No running Canvas board found for ${appId} (${paths.branch}).`);
      return;
    }
    await fetch(`${running.url}/api/stop`, { method: "POST" }).catch(() => {});
    clearInstance(paths);
    if (json) console.log(JSON.stringify({ ok: true, appId, stopped: true, port: running.port }));
    else console.log(`Stopped Disposabl Canvas for ${appId} (:${running.port}).`);
    return;
  }

  if (subcommand === "status") {
    const running = await probeRunningInstance(paths);
    const snapshot = buildLiveSnapshot(paths, {
      mobileUnlocked: Boolean(running?.health?.sandbox?.mobileUnlocked || isSandboxEnvironment()),
    });
    const comments = readComments(paths);
    const openComments = comments.filter((c) => c.status !== "resolved").length;
    const out = {
      appId,
      branch: paths.branch,
      headSha: paths.headSha,
      worktreeRoot: paths.worktreeRoot,
      cacheDir: paths.cacheDir,
      objectsDir: paths.objectsDir,
      running: Boolean(running),
      url: running?.url ?? null,
      port: running?.port ?? null,
      sandbox: running?.health?.sandbox ?? {
        mode: isSandboxEnvironment() ? "sandbox" : "localhost",
      },
      screens: snapshot.screens.length,
      targets: snapshot.targets.map((t) => ({ id: t.id, locked: t.locked })),
      sessions: snapshot.sessions.map((s) => ({
        id: s.id,
        label: s.label,
        role: s.role,
        username: s.username,
        hasSession: s.hasSession,
      })),
      comments: { total: comments.length, open: openComments },
    };
    if (json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(
      `Disposabl Canvas — ${appId} (${paths.branch}${paths.headSha ? ` @ ${paths.headSha}` : ""})`,
    );
    console.log(`  Worktree: ${paths.worktreeRoot}`);
    console.log(`  Board:    ${running ? `${running.url} (running)` : "stopped"}`);
    console.log(
      `  Targets:  ${snapshot.targets.map((t) => (t.locked ? `${t.id} [locked]` : t.id)).join(", ")}`,
    );
    console.log(`  Screens:  ${snapshot.screens.length} discovered`);
    console.log(
      `  Users:    ${snapshot.sessions.map((s) => `${s.label}${s.hasSession ? "" : " (auto)"}`).join(", ")}`,
    );
    console.log(`  Comments: ${openComments} open (${comments.length} total)`);
    console.log(`  Cache:    ${paths.cacheDir}`);
    return;
  }

  if (subcommand === "users" || subcommand === "sessions") {
    const deleteId =
      parsed.deleteUser || (rest[0] === "delete" || rest[0] === "rm" ? rest[1] : null);
    if (deleteId) {
      if (
        !isValidSessionId(deleteId) ||
        deleteId === DEFAULT_SESSION_ID ||
        deleteId === DEFAULT_SIGNED_IN_SESSION_ID
      ) {
        throw new Error(`Cannot delete built-in session "${deleteId}".`);
      }
      const ok = deleteSession(paths, deleteId);
      if (!ok) throw new Error(`User session "${deleteId}" not found.`);
      if (json) console.log(JSON.stringify({ ok: true, deleted: deleteId }));
      else console.log(`Removed user session "${deleteId}" from ${appId} (${paths.branch}).`);
      return;
    }
    const sessions = listCanvasSessions(paths);
    if (json) {
      console.log(JSON.stringify({ appId, branch: paths.branch, sessions }, null, 2));
      return;
    }
    console.log(`Disposabl Canvas users — ${appId} (${paths.branch}):`);
    for (const s of sessions) {
      const status =
        s.id === DEFAULT_SESSION_ID
          ? "built-in anonymous"
          : s.hasSession
            ? `signed in${s.username ? ` (@${s.username})` : ""}`
            : s.autoProvision
              ? "auto-provisioned on sync"
              : "not signed in yet";
      const meta = [s.role, s.email, status].filter(Boolean).join(" · ");
      console.log(`  ${s.id.padEnd(18)} ${s.label} — ${meta}`);
    }
    return;
  }

  if (subcommand === "login") {
    const rawId = rest[0] || parsed.users?.[0] || parsed.role || DEFAULT_SIGNED_IN_SESSION_ID;
    const id = sanitizeSessionId(rawId, DEFAULT_SIGNED_IN_SESSION_ID);
    if (id === DEFAULT_SESSION_ID) {
      throw new Error(
        'Cannot sign in as "signed-out". Pass a role name such as "signed-in" or "admin".',
      );
    }
    const label = parsed.role || (id === DEFAULT_SIGNED_IN_SESSION_ID ? "Signed in" : rawId);
    if (!json) {
      console.log(
        parsed.autoCreate
          ? `Auto-provisioning test user "${label}" for ${appId} (${paths.branch})...`
          : parsed.headless
            ? `Capturing headless login session for "${label}" (${id})...`
            : `Opening browser login for "${label}" (${id}) — sign in and close the browser window to save.`,
      );
    }
    const session = await captureSessionLogin(paths, {
      id,
      label,
      role: parsed.role || (id === DEFAULT_SIGNED_IN_SESSION_ID ? "Default user" : rawId),
      email: parsed.email,
      loginPath: parsed.loginUrl,
      headless: parsed.headless,
      autoCreate: parsed.autoCreate,
      devPort: parsed.devPort,
      devUrl: parsed.devUrl,
    });
    if (json) {
      console.log(JSON.stringify({ ok: true, appId, branch: paths.branch, session }, null, 2));
      return;
    }
    console.log(
      `Saved session "${session.label}" (${session.id}${session.username ? ` · @${session.username}` : ""}).`,
    );
    return;
  }

  if (subcommand === "comments") {
    const action = rest[0];
    if (action === "add") {
      const bodyText = parsed.commentBody || rest.slice(1).join(" ").trim();
      if (!bodyText) {
        throw new Error(
          `Usage: ${bin} canvas comments add --route <route> --body "<feedback>" [--target web-desktop] [--theme dark] [--selector <sel>] [--author agent]`,
        );
      }
      const snapshot = buildLiveSnapshot(paths);
      const route = parsed.commentRoute || parsed.routes?.[0] || "/";
      const screen = snapshot.screens.find((s) => s.route === route) || snapshot.screens[0] || null;
      const target = parsed.targets?.[0] || "web-desktop";
      const theme = parsed.themes?.[0] || detectSystemTheme();
      const orientation =
        parsed.orientations?.[0] || (target === "web-desktop" ? "landscape" : "portrait");
      const sessionId = parsed.users?.[0] || DEFAULT_SESSION_ID;
      const sessObj = snapshot.sessions.find((s) => s.id === sessionId);
      const stateId = parsed.commentState || "default";
      const variantKey = makeVariantKey(target, theme, orientation, sessionId);
      const stateObj = screen?.states?.find((st) => st.id === stateId) || screen?.states?.[0];
      const variant = stateObj?.variants?.[variantKey] || null;

      const created = addComment(paths, {
        screenId: screen?.id || "home",
        stateId,
        variantKey,
        target,
        theme,
        orientation,
        sessionId,
        sessionLabel:
          sessObj?.label || (sessionId === DEFAULT_SESSION_ID ? "Signed out" : sessionId),
        route,
        sourceFile: screen?.sourceFile || null,
        xPct: Number.isFinite(parsed.commentX) ? parsed.commentX : 0.5,
        yPx: Number.isFinite(parsed.commentY) ? parsed.commentY : 200,
        contentWidth: variant?.contentWidth || (target === "web-desktop" ? 1440 : 390),
        contentHeight: variant?.contentHeight || (target === "web-desktop" ? 900 : 844),
        element:
          parsed.commentSelector || parsed.commentLabel
            ? {
                selector: parsed.commentSelector || null,
                label: parsed.commentLabel || null,
                role: null,
              }
            : null,
        author: parsed.commentAuthor === "user" ? "user" : "agent",
        body: bodyText,
      });
      if (json) console.log(JSON.stringify(created, null, 2));
      else
        console.log(
          `Added comment ${created.id} on ${created.route} (${created.target}): ${created.body}`,
        );
      return;
    }
    if (action === "edit") {
      const targetId = rest[1];
      const bodyText = parsed.commentBody || rest.slice(2).join(" ").trim();
      if (!targetId || !bodyText) {
        throw new Error(`Usage: ${bin} canvas comments edit <commentId> --body "<new text>"`);
      }
      const updated = updateCommentStatus(paths, targetId, { body: bodyText });
      if (!updated) throw new Error(`Comment "${targetId}" not found.`);
      if (json) console.log(JSON.stringify(updated, null, 2));
      else console.log(`Updated comment ${updated.id}.`);
      return;
    }
    if (action === "delete" || action === "rm") {
      const targetId = rest[1];
      if (!targetId) throw new Error(`Usage: ${bin} canvas comments delete <commentId>`);
      const removed = deleteComment(paths, targetId);
      if (!removed) throw new Error(`Comment "${targetId}" not found.`);
      if (json) console.log(JSON.stringify({ ok: true, deleted: targetId }, null, 2));
      else console.log(`Deleted comment ${targetId}.`);
      return;
    }
    if (action === "resolve" || action === "reopen") {
      const targetId = rest[1];
      if (!targetId) throw new Error(`Usage: ${bin} canvas comments ${action} <commentId>`);
      const updated = updateCommentStatus(paths, targetId, {
        status: action === "resolve" ? "resolved" : "open",
        ...(parsed.commentNote ? { resolutionNote: parsed.commentNote } : {}),
      });
      if (!updated) throw new Error(`Comment "${targetId}" not found.`);
      if (json) console.log(JSON.stringify(updated, null, 2));
      else console.log(`Comment ${updated.id} marked ${updated.status}.`);
      return;
    }

    const allComments = readComments(paths);
    const list = parsed.onlyOpen ? allComments.filter((c) => c.status !== "resolved") : allComments;
    if (parsed.prompt) {
      console.log(formatCommentsPrompt(appId, paths.branch, allComments));
      return;
    }
    if (json) {
      console.log(JSON.stringify({ appId, branch: paths.branch, comments: list }, null, 2));
      return;
    }
    if (!list.length) {
      console.log(`No ${parsed.onlyOpen ? "open " : ""}comments for ${appId} (${paths.branch}).`);
      return;
    }
    for (const c of list) {
      const loc = c.sourceFile ? ` (${c.sourceFile})` : "";
      const userTag =
        c.sessionId && c.sessionId !== DEFAULT_SESSION_ID
          ? ` [${c.sessionLabel || c.sessionId}]`
          : "";
      console.log(
        `[${c.status === "resolved" ? "x" : " "}] ${c.id} · ${c.route} · ${c.target} ${c.theme}/${c.orientation}${userTag}${loc}`,
      );
      if (c.element?.selector || c.element?.label) {
        console.log(`    el: ${[c.element.selector, c.element.label].filter(Boolean).join(" — ")}`);
      }
      console.log(`    ${c.body}`);
    }
    return;
  }

  if (subcommand === "sync") {
    const defaultTheme = detectSystemTheme();
    const syncTargets = parsed.targets ?? (parsed.all ? null : ["web-desktop"]);
    const syncThemes = parsed.themes ?? (parsed.all ? ["light", "dark"] : [defaultTheme]);
    const syncSessions = parsed.users?.length
      ? parsed.users.includes("all")
        ? "all"
        : parsed.users
      : [DEFAULT_SESSION_ID];
    const snapshot = await runCanvasSync(paths, {
      fresh: parsed.fresh,
      devPort: parsed.devPort,
      devUrl: parsed.devUrl,
      targets: syncTargets,
      themes: syncThemes,
      orientations: parsed.orientations,
      sessions: syncSessions,
      routes: parsed.routes,
      workers: parsed.workers,
      onProgress: ({ job, cached }) => {
        if (!json) {
          process.stderr.write(
            `  ${cached ? "cache" : "snap "} ${job.target.padEnd(11)} ${job.theme.padEnd(5)} ${job.orientation.padEnd(9)} ${job.route}\n`,
          );
        }
      },
    });
    if (json) {
      console.log(JSON.stringify(snapshot, null, 2));
      return;
    }
    const st = snapshot.stats;
    console.log(
      `Synced ${appId} (${paths.branch}): ${snapshot.screens.length} screens · ${st.captured} captured, ${st.cached} cached in ${(st.durationMs / 1000).toFixed(1)}s`,
    );
    for (const w of snapshot.warnings || []) console.error(`  warning: ${w}`);
    return;
  }

  // Default subcommand: `open` — start (or reuse) the Canvas board server!
  const result = await withAsyncInstanceLock(paths.instanceLockPath, async () => {
    const running = await probeRunningInstance(paths);
    if (running) {
      return { reused: true, running };
    }
    const srv = await startCanvasBoardServer(paths, {
      host: parsed.host,
      port: parsed.port,
      strictPort: parsed.strictPort,
      devPort: parsed.devPort,
      devUrl: parsed.devUrl,
      targets: parsed.targets,
      routes: parsed.routes,
      workers: parsed.workers,
      noSync: parsed.noSync,
    });
    return { reused: false, srv };
  });

  if (result.reused) {
    const { running } = result;
    if (parsed.fresh) {
      const defaultTheme = detectSystemTheme();
      const target = parsed.targets?.[0] || "web-desktop";
      const theme = parsed.themes?.[0] || defaultTheme;
      const orientation =
        parsed.orientations?.[0] || (target === "web-desktop" ? "landscape" : "portrait");
      await fetch(`${running.url}/api/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fresh: true, target, theme, orientation }),
      }).catch(() => {});
    }
    if (!parsed.noOpen) openBrowser(running.url);
    if (json) {
      console.log(
        JSON.stringify({
          ok: true,
          reused: true,
          appId,
          branch: paths.branch,
          url: running.url,
          port: running.port,
        }),
      );
    } else {
      console.log(`Disposabl Canvas ready for ${appId} (${paths.branch}): ${running.url}`);
    }
    return;
  }

  const { srv } = result;

  if (!parsed.noSync && (parsed.all || parsed.fresh)) {
    const defaultTheme = detectSystemTheme();
    const syncTargets = parsed.targets ?? (parsed.all ? null : ["web-desktop"]);
    const syncThemes = parsed.themes ?? (parsed.all ? ["light", "dark"] : [defaultTheme]);
    const syncSessionId = parsed.users?.[0] || DEFAULT_SESSION_ID;
    void srv
      .triggerSync({
        fresh: parsed.fresh,
        targets: syncTargets,
        themes: syncThemes,
        orientations: parsed.orientations,
        sessionId: syncSessionId,
      })
      .catch(() => {});
  }

  if (!parsed.noOpen) openBrowser(srv.url);

  if (json) {
    console.log(
      JSON.stringify({
        ok: true,
        reused: false,
        appId,
        branch: paths.branch,
        url: srv.url,
        port: srv.port,
        host: srv.host,
        sandbox: srv.sandboxManager.getStatus(),
      }),
    );
  } else {
    const sb = srv.sandboxManager.getStatus();
    console.log(
      `Disposabl Canvas — ${appId} (${paths.branch}) -> ${srv.url}${sb.mode === "sandbox" ? " [sandbox: mobile unlocked]" : ""}`,
    );
  }

  await new Promise((resolveExit) => {
    const shutdown = () => {
      Promise.resolve(srv.close()).finally(() => resolveExit());
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    if (process.platform === "win32") process.once("SIGBREAK", shutdown);
    srv.server.once("close", resolveExit);
  });
}

// Allow direct execution via `node canvas/index.mjs ...` (used by `disposabl-kit canvas`)
const isDirect =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  runCanvasCommand({ tail: process.argv.slice(2), bin: "disposabl-kit" }).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
