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
  const cirroEvents = [];
  const highlights = [];
  const beats = [];
  const frames = [];
  let startTimeMs = 0;
  let firstFrameTimeMs = 0;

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

    const hideCursorScript = `(() => {
      if (document.getElementById("__disposabl_hide_cursor")) return;
      const s = document.createElement("style");
      s.id = "__disposabl_hide_cursor";
      s.textContent = "* { cursor: none !important; }";
      (document.head || document.documentElement).appendChild(s);
    })()`;
    if (rawForCirro) {
      await evalJs(cdp, hideCursorScript).catch(() => {});
    } else {
      await evalJs(cdp, CURSOR_OVERLAY_SCRIPT);
    }

    const clampX = (v) => Math.max(0, Math.min(width - 1, Math.round(v)));
    const clampY = (v) => Math.max(0, Math.min(height - 1, Math.round(v)));
    const clampRect = (r) => {
      if (!r || !(r.width > 0) || !(r.height > 0)) return null;
      const pad = 8;
      const x = Math.max(0, Math.floor(r.left - pad));
      const y = Math.max(0, Math.floor(r.top - pad));
      const maxW = width - x;
      const maxH = height - y;
      const w = Math.min(maxW, Math.ceil(r.width + pad * 2));
      const h = Math.min(maxH, Math.ceil(r.height + pad * 2));
      return w >= 12 && h >= 12 ? { x, y, width: w, height: h } : null;
    };
    const nowSourceMs = () => Math.max(0, Date.now() - (firstFrameTimeMs || startTimeMs));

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
          const capturedAt = Date.now();
          if (idx === 0) firstFrameTimeMs = capturedAt;
          const tsMs = capturedAt - firstFrameTimeMs;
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

    // Wait for frame 0 before dispatching pointer/keyboard events so Cirro source_ms aligns with frame 0.
    for (let i = 0; i < 60 && frames.length === 0; i++) await sleep(50);

    let curX = clampX(width * 0.5);
    let curY = clampY(height * 0.45);
    cirroEvents.push({ type: "move", source_ms: nowSourceMs(), position: { x: curX, y: curY } });

    const moveCursorSmooth = async (targetX, targetY, steps = 10) => {
      const startX = curX;
      const startY = curY;
      for (let s = 1; s <= steps; s++) {
        const p = s / steps;
        const ease = 1 - Math.pow(1 - p, 3);
        curX = clampX(startX + (targetX - startX) * ease);
        curY = clampY(startY + (targetY - startY) * ease);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: curX, y: curY });
        if (!rawForCirro) {
          await evalJs(cdp, `window.__disposablCursor?.move(${curX}, ${curY})`).catch(() => {});
        }
        const tMs = nowSourceMs();
        events.push({ type: "pointermove", tMs, x: curX, y: curY });
        if (s === steps || s % 2 === 0) {
          cirroEvents.push({ type: "move", source_ms: tMs, position: { x: curX, y: curY } });
        }
        await sleep(32);
      }
    };

    const clickAt = async (x, y, rect = null) => {
      const cx = clampX(x);
      const cy = clampY(y);
      await moveCursorSmooth(cx, cy, 10);
      if (!rawForCirro) {
        await evalJs(cdp, `window.__disposablCursor?.click(${cx}, ${cy})`).catch(() => {});
      }
      const clickStart = nowSourceMs();
      events.push({ type: "pointerdown", tMs: clickStart, x: cx, y: cy, button: 0 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", clickCount: 1 });
      await sleep(70);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "left", clickCount: 1 });
      const clickEnd = nowSourceMs();
      events.push({ type: "pointerup", tMs: clickEnd, x: cx, y: cy, button: 0 });
      events.push({ type: "click", tMs: clickEnd, x: cx, y: cy, button: 0 });
      cirroEvents.push({ type: "click", source_ms: clickEnd, position: { x: cx, y: cy }, button: "left" });
      const clamped = clampRect(rect);
      if (clamped) {
        highlights.push({ startMs: Math.max(0, clickStart - 250), endMs: clickEnd + 1150, rect: clamped });
      }
      await sleep(450);
    };

    const smoothScrollTo = async (targetY, steps = 14) => {
      const startY = Number(await evalJs(cdp, "window.scrollY || 0").catch(() => 0)) || 0;
      cirroEvents.push({ type: "scroll", source_ms: nowSourceMs(), position: { x: curX, y: curY } });
      for (let s = 1; s <= steps; s++) {
        const p = s / steps;
        const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        const y = Math.round(startY + (targetY - startY) * ease);
        await evalJs(cdp, `window.scrollTo(0, ${y})`).catch(() => {});
        await sleep(45);
      }
    };

    const queryElementTarget = async (selector) => evalJs(cdp, `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0
        ? {
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          }
        : null;
    })()`).catch(() => null);

    // Establish initial state cleanly (~1.1s)
    const introStart = nowSourceMs();
    await sleep(1100);
    if (!Array.isArray(actions) || actions.length === 0) {
      beats.push({ startMs: introStart, endMs: nowSourceMs() + 300, caption: "Open the preview page" });
    }

    if (Array.isArray(actions) && actions.length > 0) {
      for (const act of actions) {
        const beatStart = nowSourceMs();
        if (act.type === "wait") {
          await sleep(Number(act.ms) || 800);
        } else if (act.type === "scroll") {
          await smoothScrollTo(Number(act.y) || 400);
          await sleep(450);
        } else if (act.type === "hover" && act.selector) {
          const pt = await queryElementTarget(act.selector);
          if (pt) {
            await moveCursorSmooth(pt.x, pt.y, 10);
            const clamped = clampRect(pt.rect);
            if (clamped) highlights.push({ startMs: Math.max(0, nowSourceMs() - 150), endMs: nowSourceMs() + 1200, rect: clamped });
            await sleep(Number(act.ms) || 700);
          }
        } else if (act.type === "click" && act.selector) {
          const pt = await queryElementTarget(act.selector);
          if (pt) await clickAt(pt.x, pt.y, pt.rect);
        } else if (act.type === "fill" && act.selector) {
          const pt = await queryElementTarget(act.selector);
          if (pt) await clickAt(pt.x, pt.y, pt.rect);
          const text = String(act.text || "");
          if (text.length > 0) {
            const typingStart = nowSourceMs();
            for (const ch of text) {
              await cdp.send("Input.dispatchKeyEvent", { type: "char", text: ch });
              events.push({ type: "keydown", tMs: nowSourceMs(), key: "char" });
              await sleep(45);
            }
            const display = act.protected
              ? { mode: "protected" }
              : act.safeText
                ? { mode: "text", text }
                : { mode: "count", characters: text.length };
            cirroEvents.push({ type: "typing", source_ms: typingStart, display });
          }
          await sleep(300);
        } else if (act.type === "navigate" && act.url) {
          await cdp.send("Page.navigate", { url: act.url });
          await sleep(1200);
          if (rawForCirro) await evalJs(cdp, hideCursorScript).catch(() => {});
          else await evalJs(cdp, CURSOR_OVERLAY_SCRIPT).catch(() => {});
        }
        if (act.caption) {
          beats.push({ startMs: beatStart, endMs: Math.max(beatStart + 900, nowSourceMs()), caption: String(act.caption) });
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
            return visible
              ? {
                  x: Math.round(r.left + r.width / 2),
                  y: Math.round(r.top + r.height / 2),
                  rect: { left: r.left, top: r.top, width: r.width, height: r.height },
                  text,
                  tag: el.tagName,
                }
              : null;
          })
          .filter(Boolean);
        return { maxScroll, first: candidates[0] || null, second: candidates[1] || null };
      })()`).catch(() => ({ maxScroll: 0, first: null, second: null }));

      if (layout?.first) {
        const bStart = nowSourceMs();
        await moveCursorSmooth(layout.first.x, layout.first.y, 10);
        const clamped = clampRect(layout.first.rect);
        if (clamped) highlights.push({ startMs: Math.max(0, bStart), endMs: nowSourceMs() + 900, rect: clamped });
        await sleep(650);
        beats.push({
          startMs: bStart,
          endMs: nowSourceMs(),
          caption: layout.first.text ? `Inspect ${layout.first.text}` : "Inspect the primary control",
        });
      }
      if (layout?.maxScroll > 120) {
        const sStart = nowSourceMs();
        await smoothScrollTo(Math.min(layout.maxScroll, Math.round(height * 0.72)), 14);
        await sleep(950);
        if (layout.maxScroll > height * 1.1) {
          await smoothScrollTo(Math.min(layout.maxScroll, Math.round(height * 1.45)), 12);
          await sleep(850);
        }
        beats.push({ startMs: sStart, endMs: nowSourceMs(), caption: "Scroll through the updated layout" });
        const rStart = nowSourceMs();
        await smoothScrollTo(0, 12);
        await sleep(750);
        beats.push({ startMs: rStart, endMs: nowSourceMs(), caption: "Return to the top view" });
      } else {
        if (layout?.second) {
          const b2Start = nowSourceMs();
          await moveCursorSmooth(layout.second.x, layout.second.y, 10);
          const clamped = clampRect(layout.second.rect);
          if (clamped) highlights.push({ startMs: Math.max(0, b2Start), endMs: nowSourceMs() + 900, rect: clamped });
          await sleep(800);
          beats.push({
            startMs: b2Start,
            endMs: nowSourceMs(),
            caption: layout.second.text ? `Check ${layout.second.text}` : "Inspect secondary view",
          });
        }
        await sleep(1200);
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
    rawForCirro: Boolean(rawForCirro),
    platform: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
    frameCount: frames.length,
    durationMs: frames[frames.length - 1].tsMs + 400,
    mp4Path,
    events,
    cirroEvents,
    highlights,
    beats,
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
