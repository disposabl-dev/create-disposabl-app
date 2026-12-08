#!/usr/bin/env bun
/**
 * Universal Live Walkthrough Recorder (Codex, Claude Code, Antigravity, CI).
 *
 * Zero-dependency Chromium CDP screencast + interactive cursor/click-ripple recorder.
 * Works out of the box in any generated Disposabl app with only Chrome/Chromium + FFmpeg
 * (no Playwright npm dependency required), and emits a Cirro-compatible event journal
 * (`events.json`) + raw PNG frames + encoded H.264 MP4 (and optional VP9 WebM).
 *
 * Usage:
 *   bun capture-walkthrough.mjs \
 *     --url <https://preview-url> \
 *     --out-dir <dir> \
 *     [--viewport 1280x800] \
 *     [--actions <actions.json>] \
 *     [--cursor-overlay | --raw-for-cirro] \
 *     [--duration 8] \
 *     [--fps 24]
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function parseArgs(argv) {
  const opts = {};
  const flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags.add(key);
    } else {
      opts[key] = next;
      i++;
    }
  }
  return { opts, flags };
}

function which(bin) {
  const res = spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" });
  if (res.status === 0) {
    const first = (res.stdout || "").trim().split(/\r?\n/)[0];
    if (first && existsSync(first)) return first;
  }
  return null;
}

export function findChrome() {
  const candidates = [
    process.env.CHROME,
    process.env.PLAYWRIGHT_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const pwRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    "/opt/disposabl-devices/ms-playwright",
    join(process.env.HOME || "", ".cache/ms-playwright"),
    join(process.env.HOME || "", "Library/Caches/ms-playwright"),
  ].filter(Boolean);
  for (const root of pwRoots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root).sort().reverse()) {
      if (!entry.startsWith("chromium")) continue;
      for (const rel of [
        "chrome-linux/chrome",
        "chrome-linux64/chrome",
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      ]) {
        const full = join(root, entry, rel);
        if (existsSync(full)) return full;
      }
    }
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function launchChromeCdp(chromePath, width, height, profileDir) {
  const proc = spawn(chromePath, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--mute-audio",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let stderr = "";
  const wsBrowserUrl = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`Timed out waiting for Chrome DevTools endpoint: ${stderr.slice(-400)}`)), 20_000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        res(m[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      rej(new Error(`Chrome exited early (${code}): ${stderr.slice(-400)}`));
    });
  });

  const baseHttp = wsBrowserUrl.replace(/^ws:\/\//, "http://").replace(/\/devtools\/.*$/, "");
  let pageTarget = null;
  for (let i = 0; i < 20; i++) {
    const list = await fetch(`${baseHttp}/json/list`).then((r) => r.json()).catch(() => []);
    pageTarget = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (pageTarget) break;
    await sleep(100);
  }
  if (!pageTarget) throw new Error("Chrome started but no page target was exposed over CDP.");

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  return { proc, cdp: new CdpClient(ws) };
}

const CURSOR_OVERLAY_SCRIPT = `(() => {
  if (window.__disposablCursor) return;
  const style = document.createElement("style");
  style.id = "__disposabl_cursor_style";
  style.textContent = \`
    * { cursor: none !important; }
    #__disposabl_pointer {
      position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none;
      width: 24px; height: 24px; transform: translate3d(-100px, -100px, 0);
      filter: drop-shadow(0 2px 6px rgba(0,0,0,0.45));
      transition: transform 70ms linear;
    }
    .__disposabl_ripple {
      position: fixed; z-index: 2147483646; pointer-events: none;
      width: 34px; height: 34px; margin-left: -17px; margin-top: -17px;
      border-radius: 999px; border: 2.5px solid rgba(74, 143, 255, 0.92);
      background: rgba(74, 143, 255, 0.22);
      animation: __disposabl_ripple_anim 520ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    @keyframes __disposabl_ripple_anim {
      0% { transform: scale(0.35); opacity: 0.95; }
      100% { transform: scale(1.65); opacity: 0; }
    }
  \`;
  document.head.appendChild(style);
  const el = document.createElement("div");
  el.id = "__disposabl_pointer";
  el.innerHTML = \`<svg viewBox="0 0 24 24" width="24" height="24" fill="none">
    <path d="M5 3L19 12.5L12.2 13.7L9.3 20.5L5 3Z" fill="#0b0d11" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>
  </svg>\`;
  document.documentElement.appendChild(el);
  window.__disposablCursor = {
    move(x, y) { el.style.transform = \`translate3d(\${x}px, \${y}px, 0)\`; },
    click(x, y) {
      el.style.transform = \`translate3d(\${x}px, \${y}px, 0) scale(0.86)\`;
      setTimeout(() => { el.style.transform = \`translate3d(\${x}px, \${y}px, 0)\`; }, 130);
      const r = document.createElement("div");
      r.className = "__disposabl_ripple";
      r.style.left = x + "px";
      r.style.top = y + "px";
      document.documentElement.appendChild(r);
      setTimeout(() => r.remove(), 560);
    },
  };
})();`;

async function evalJs(cdp, expression) {
  const res = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`Page eval error: ${res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

export async function recordWalkthrough({
  url,
  outDir,
  width = 1280,
  height = 800,
  fps = 24,
  actions = null,
  rawForCirro = false,
  colorScheme = null,
}) {
  const chrome = findChrome();
  if (!chrome) throw new Error("Chromium/Chrome was not found in PATH or Playwright cache.");
  const ffmpeg = which("ffmpeg");
  if (!ffmpeg) throw new Error("ffmpeg is required to encode walkthrough videos.");

  mkdirSync(outDir, { recursive: true });
  const framesDir = join(outDir, "frames");
  mkdirSync(framesDir, { recursive: true });
  const profileDir = join(tmpdir(), `disposabl-cdp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  mkdirSync(profileDir, { recursive: true });

  const { proc, cdp } = await launchChromeCdp(chrome, width, height, profileDir);
  const events = [];
  const frames = [];
  let startTimeMs = 0;

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 480,
    });
    if (colorScheme === "dark" || colorScheme === "light") {
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: colorScheme }],
      });
    }

    await cdp.send("Page.navigate", { url });
    // Wait for page load + initial hydration/paint
    for (let i = 0; i < 40; i++) {
      const ready = await evalJs(cdp, `document.readyState === "complete"`).catch(() => false);
      if (ready) break;
      await sleep(250);
    }
    await sleep(900);

    if (rawForCirro) {
      await evalJs(cdp, `(() => { const s = document.createElement("style"); s.textContent = "* { cursor: none !important; }"; document.head.appendChild(s); })()`);
    } else {
      await evalJs(cdp, CURSOR_OVERLAY_SCRIPT);
    }

    // Frame sampling loop via Page.captureScreenshot at steady cadence (deterministic even on static frames)
    let recording = true;
    startTimeMs = Date.now();
    const intervalMs = Math.max(40, Math.round(1000 / Math.min(fps, 15)));
    const captureLoop = (async () => {
      let idx = 0;
      while (recording) {
        const t0 = Date.now();
        try {
          const shot = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
          const tsMs = Date.now() - startTimeMs;
          const file = `frame-${String(idx).padStart(5, "0")}.png`;
          writeFileSync(join(framesDir, file), Buffer.from(shot.data, "base64"));
          frames.push({ file, tsMs });
          idx++;
        } catch {
          break;
        }
        const elapsed = Date.now() - t0;
        if (elapsed < intervalMs) await sleep(intervalMs - elapsed);
      }
    })();

    let curX = Math.round(width * 0.5);
    let curY = Math.round(height * 0.45);
    const moveCursorSmooth = async (targetX, targetY, steps = 10) => {
      const startX = curX;
      const startY = curY;
      for (let s = 1; s <= steps; s++) {
        const p = s / steps;
        const ease = 1 - Math.pow(1 - p, 3);
        curX = Math.round(startX + (targetX - startX) * ease);
        curY = Math.round(startY + (targetY - startY) * ease);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: curX, y: curY });
        if (!rawForCirro) {
          await evalJs(cdp, `window.__disposablCursor?.move(${curX}, ${curY})`).catch(() => {});
        }
        events.push({ type: "pointermove", tMs: Date.now() - startTimeMs, x: curX, y: curY });
        await sleep(32);
      }
    };

    const clickAt = async (x, y) => {
      await moveCursorSmooth(x, y, 10);
      if (!rawForCirro) {
        await evalJs(cdp, `window.__disposablCursor?.click(${x}, ${y})`).catch(() => {});
      }
      events.push({ type: "pointerdown", tMs: Date.now() - startTimeMs, x, y, button: 0 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await sleep(70);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      events.push({ type: "pointerup", tMs: Date.now() - startTimeMs, x, y, button: 0 });
      events.push({ type: "click", tMs: Date.now() - startTimeMs, x, y, button: 0 });
      await sleep(450);
    };

    const smoothScrollTo = async (targetY, steps = 14) => {
      const startY = Number(await evalJs(cdp, "window.scrollY || 0").catch(() => 0)) || 0;
      for (let s = 1; s <= steps; s++) {
        const p = s / steps;
        const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        const y = Math.round(startY + (targetY - startY) * ease);
        await evalJs(cdp, `window.scrollTo(0, ${y})`).catch(() => {});
        await sleep(45);
      }
    };

    // Establish initial state cleanly (~1.1s)
    await sleep(1100);

    if (Array.isArray(actions) && actions.length > 0) {
      for (const act of actions) {
        if (act.type === "wait") {
          await sleep(Number(act.ms) || 800);
        } else if (act.type === "scroll") {
          await smoothScrollTo(Number(act.y) || 400);
          await sleep(450);
        } else if (act.type === "click" && act.selector) {
          const pt = await evalJs(cdp, `(() => {
            const el = document.querySelector(${JSON.stringify(act.selector)});
            if (!el) return null;
            el.scrollIntoView({ block: "center", behavior: "instant" });
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
          })()`).catch(() => null);
          if (pt) await clickAt(pt.x, pt.y);
        } else if (act.type === "fill" && act.selector) {
          const pt = await evalJs(cdp, `(() => {
            const el = document.querySelector(${JSON.stringify(act.selector)});
            if (!el) return null;
            el.focus();
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          })()`).catch(() => null);
          if (pt) await clickAt(pt.x, pt.y);
          for (const ch of String(act.text || "")) {
            await cdp.send("Input.dispatchKeyEvent", { type: "char", text: ch });
            events.push({ type: "keydown", tMs: Date.now() - startTimeMs, key: "char" });
            await sleep(45);
          }
          await sleep(300);
        } else if (act.type === "navigate" && act.url) {
          await cdp.send("Page.navigate", { url: act.url });
          await sleep(1200);
          if (!rawForCirro) await evalJs(cdp, CURSOR_OVERLAY_SCRIPT).catch(() => {});
        }
      }
    } else {
      // Intelligent automatic walkthrough: glide across primary visible interactive control & showcase page scroll
      const layout = await evalJs(cdp, `(() => {
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const candidates = [...document.querySelectorAll('a[href], button, [role="tab"], [role="button"], input')]
          .map((el) => {
            const r = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const visible = style.visibility !== "hidden" && style.opacity !== "0" && r.width >= 24 && r.height >= 20 && r.top >= 12 && r.bottom <= window.innerHeight - 12 && r.left >= 0 && r.right <= window.innerWidth;
            const text = (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 40);
            return visible ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), text, tag: el.tagName } : null;
          })
          .filter(Boolean);
        return { maxScroll, first: candidates[0] || null, second: candidates[1] || null };
      })()`).catch(() => ({ maxScroll: 0, first: null, second: null }));

      if (layout?.first) {
        await moveCursorSmooth(layout.first.x, layout.first.y, 10);
        await sleep(550);
      }
      if (layout?.maxScroll > 120) {
        await smoothScrollTo(Math.min(layout.maxScroll, Math.round(height * 0.72)), 14);
        await sleep(950);
        if (layout.maxScroll > height * 1.1) {
          await smoothScrollTo(Math.min(layout.maxScroll, Math.round(height * 1.45)), 12);
          await sleep(850);
        }
        await smoothScrollTo(0, 12);
        await sleep(750);
      } else {
        if (layout?.second) {
          await moveCursorSmooth(layout.second.x, layout.second.y, 10);
        }
        await sleep(1600);
      }
    }

    recording = false;
    await captureLoop;
  } finally {
    cdp.close();
    try { proc.kill("SIGTERM"); } catch {}
    rmSync(profileDir, { recursive: true, force: true });
  }

  if (frames.length === 0) {
    throw new Error(`No frames were captured from ${url}.`);
  }

  // Build ffmpeg concat demuxer list with exact per-frame durations so timing matches real clock
  const concatLines = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i];
    const next = frames[i + 1];
    const durSec = next ? Math.max(0.03, (next.tsMs - cur.tsMs) / 1000) : 0.4;
    concatLines.push(`file '${join(framesDir, cur.file).replace(/'/g, "'\\''")}'`);
    concatLines.push(`duration ${durSec.toFixed(4)}`);
  }
  concatLines.push(`file '${join(framesDir, frames[frames.length - 1].file).replace(/'/g, "'\\''")}'`);
  const listPath = join(outDir, "frames.ffconcat");
  writeFileSync(listPath, concatLines.join("\n") + "\n", "utf8");

  const mp4Path = join(outDir, "walkthrough.mp4");
  const res = spawnSync(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "concat", "-safe", "0", "-i", listPath,
    "-vf", `fps=${fps},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    mp4Path,
  ], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`ffmpeg walkthrough encode failed: ${(res.stderr || res.stdout || "").slice(-600)}`);
  }

  const journal = {
    url,
    width,
    height,
    fps,
    frameCount: frames.length,
    durationMs: frames[frames.length - 1].tsMs,
    mp4Path,
    events,
  };
  writeFileSync(join(outDir, "events.json"), JSON.stringify(journal, null, 2) + "\n", "utf8");
  return journal;
}

const isMain = import.meta.url === `file://${resolve(process.argv[1] || "")}`;
if (isMain) {
  try {
    const { opts, flags } = parseArgs(process.argv.slice(2));
    if (!opts.url || !(opts["out-dir"] || opts.out)) {
      console.error("Usage: capture-walkthrough.mjs --url <url> --out-dir <dir> [--viewport 1280x800] [--actions actions.json] [--raw-for-cirro] [--color-scheme dark|light]");
      process.exit(1);
    }
    const [wStr, hStr] = (opts.viewport || "1280x800").split("x");
    const actions = opts.actions ? JSON.parse(readFileSync(resolve(opts.actions), "utf8")) : null;
    const result = await recordWalkthrough({
      url: opts.url,
      outDir: resolve(opts["out-dir"] || opts.out),
      width: Number(wStr) || 1280,
      height: Number(hStr) || 800,
      fps: Number(opts.fps) || 24,
      actions,
      rawForCirro: flags.has("raw-for-cirro"),
      colorScheme: opts["color-scheme"] || null,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
