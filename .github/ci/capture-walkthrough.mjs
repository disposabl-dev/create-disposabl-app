#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv) {
  const opts = {}, flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2), next = argv[i + 1];
    if (!next || next.startsWith("--")) flags.add(key);
    else { opts[key] = next; i++; }
  }
  return { opts, flags };
}

export function which(bin) {
  const res = spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" });
  const first = res.status === 0 ? (res.stdout || "").trim().split(/\r?\n/)[0] : "";
  return first && existsSync(first) ? first : null;
}

export function findChrome() {
  for (const c of [
    process.env.CHROME, process.env.PLAYWRIGHT_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  ].filter(Boolean)) if (existsSync(c)) return c;
  for (const root of [
    process.env.PLAYWRIGHT_BROWSERS_PATH, "/opt/disposabl-devices/ms-playwright",
    join(process.env.HOME || "", ".cache/ms-playwright"), join(process.env.HOME || "", "Library/Caches/ms-playwright"),
  ].filter(Boolean)) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root).sort().reverse()) {
      if (!entry.startsWith("chromium")) continue;
      for (const rel of [
        "chrome-linux/chrome", "chrome-linux64/chrome", "chrome-headless-shell-linux64/chrome-headless-shell",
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

class CdpClient {
  constructor(ws) {
    this.ws = ws; this.nextId = 1; this.pending = new Map();
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`)) : res(msg.result);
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
  close() { try { this.ws.close(); } catch {} }
}

async function launchChromeCdp(chromePath, width, height, profileDir) {
  const proc = spawn(chromePath, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars",
    "--mute-audio", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, `--window-size=${width},${height}`, "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  const wsBrowserUrl = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`Timed out waiting for Chrome DevTools: ${stderr.slice(-400)}`)), 20_000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); res(m[1]); }
    });
    proc.on("exit", (code) => { clearTimeout(timer); rej(new Error(`Chrome exited (${code}): ${stderr.slice(-400)}`)); });
  });
  const baseHttp = wsBrowserUrl.replace(/^ws:\/\//, "http://").replace(/\/devtools\/.*$/, "");
  let target = null;
  for (let i = 0; i < 20 && !target; i++) {
    const list = await fetch(`${baseHttp}/json/list`).then((r) => r.json()).catch(() => []);
    target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!target) await sleep(100);
  }
  if (!target) throw new Error("Chrome exposed no CDP page target.");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }); });
  return { proc, cdp: new CdpClient(ws) };
}

const CURSOR_SCRIPT = `(() => {
  if (window.__disposablCursor) return;
  const s = document.createElement("style");
  s.textContent = "*{cursor:none!important}#__dp{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:24px;height:24px;transform:translate3d(-100px,-100px,0);transition:transform 70ms linear}.__dr{position:fixed;z-index:2147483646;pointer-events:none;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:999px;border:2.5px solid rgba(74,143,255,.92);background:rgba(74,143,255,.22);animation:__dra 520ms ease-out forwards}@keyframes __dra{0%{transform:scale(.35);opacity:.95}100%{transform:scale(1.65);opacity:0}}";
  document.head.appendChild(s);
  const el = document.createElement("div"); el.id = "__dp";
  el.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><path d="M5 3L19 12.5L12.2 13.7L9.3 20.5L5 3Z" fill="#0b0d11" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  document.documentElement.appendChild(el);
  window.__disposablCursor = {
    move(x, y) { el.style.transform = "translate3d(" + x + "px," + y + "px,0)"; },
    click(x, y) {
      el.style.transform = "translate3d(" + x + "px," + y + "px,0) scale(.86)";
      setTimeout(() => { el.style.transform = "translate3d(" + x + "px," + y + "px,0)"; }, 130);
      const r = document.createElement("div"); r.className = "__dr"; r.style.left = x + "px"; r.style.top = y + "px";
      document.documentElement.appendChild(r); setTimeout(() => r.remove(), 560);
    },
  };
})();`;

const HIDE_CURSOR_SCRIPT = `(() => { if (document.getElementById("__dhc")) return; const s = document.createElement("style"); s.id = "__dhc"; s.textContent = "*{cursor:none!important}"; (document.head || document.documentElement).appendChild(s); })();`;

async function evalJs(cdp, expression) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error(`Page eval error: ${res.exceptionDetails.text}`);
  return res.result?.value;
}

export async function recordWalkthrough({ url, outDir, width = 1280, height = 800, fps = 24, actions = null, rawForCirro = false, colorScheme = null }) {
  const chrome = findChrome(), ffmpeg = which("ffmpeg");
  if (!chrome) throw new Error("Chromium/Chrome not found.");
  if (!ffmpeg) throw new Error("ffmpeg is required.");
  mkdirSync(join(outDir, "frames"), { recursive: true });
  const framesDir = join(outDir, "frames");
  const profileDir = join(tmpdir(), `disposabl-cdp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  mkdirSync(profileDir, { recursive: true });

  const { proc, cdp } = await launchChromeCdp(chrome, width, height, profileDir);
  const events = [], cirroEvents = [], highlights = [], beats = [], frames = [];
  let startMs = 0, firstFrameMs = 0;

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 480 });
    if (colorScheme === "dark" || colorScheme === "light") {
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: colorScheme }] });
    }
    await cdp.send("Page.navigate", { url });
    for (let i = 0; i < 40; i++) {
      if (await evalJs(cdp, 'document.readyState === "complete"').catch(() => false)) break;
      await sleep(250);
    }
    await sleep(900);
    await evalJs(cdp, rawForCirro ? HIDE_CURSOR_SCRIPT : CURSOR_SCRIPT).catch(() => {});

    const clamp = (v, max) => Math.max(0, Math.min(max - 1, Math.round(v)));
    const clampRect = (r) => {
      if (!r || !(r.width > 0) || !(r.height > 0)) return null;
      const x = Math.max(0, Math.floor(r.left - 8)), y = Math.max(0, Math.floor(r.top - 8));
      const w = Math.min(width - x, Math.ceil(r.width + 16)), h = Math.min(height - y, Math.ceil(r.height + 16));
      return w >= 12 && h >= 12 ? { x, y, width: w, height: h } : null;
    };
    const nowMs = () => Math.max(0, Date.now() - (firstFrameMs || startMs));

    let recording = true;
    startMs = Date.now();
    const intervalMs = Math.max(40, Math.round(1000 / Math.min(fps, 15)));
    const captureLoop = (async () => {
      for (let idx = 0; recording; idx++) {
        const t0 = Date.now();
        try {
          const shot = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
          const ts = Date.now();
          if (idx === 0) firstFrameMs = ts;
          const file = `frame-${String(idx).padStart(5, "0")}.png`;
          writeFileSync(join(framesDir, file), Buffer.from(shot.data, "base64"));
          frames.push({ file, tsMs: ts - firstFrameMs });
        } catch { break; }
        const dt = Date.now() - t0;
        if (dt < intervalMs) await sleep(intervalMs - dt);
      }
    })();
    for (let i = 0; i < 60 && frames.length === 0; i++) await sleep(50);

    let curX = clamp(width * 0.5, width), curY = clamp(height * 0.45, height);
    cirroEvents.push({ type: "move", source_ms: nowMs(), position: { x: curX, y: curY } });

    const moveTo = async (tx, ty, steps = 10) => {
      const sx = curX, sy = curY;
      for (let s = 1; s <= steps; s++) {
        const ease = 1 - Math.pow(1 - s / steps, 3);
        curX = clamp(sx + (tx - sx) * ease, width);
        curY = clamp(sy + (ty - sy) * ease, height);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: curX, y: curY });
        if (!rawForCirro) await evalJs(cdp, `window.__disposablCursor?.move(${curX},${curY})`).catch(() => {});
        const tMs = nowMs();
        events.push({ type: "pointermove", tMs, x: curX, y: curY });
        if (s === steps || s % 2 === 0) cirroEvents.push({ type: "move", source_ms: tMs, position: { x: curX, y: curY } });
        await sleep(32);
      }
    };
    const clickAt = async (x, y, rect = null) => {
      const cx = clamp(x, width), cy = clamp(y, height);
      await moveTo(cx, cy);
      if (!rawForCirro) await evalJs(cdp, `window.__disposablCursor?.click(${cx},${cy})`).catch(() => {});
      const t0 = nowMs();
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", clickCount: 1 });
      await sleep(70);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "left", clickCount: 1 });
      const t1 = nowMs();
      events.push({ type: "click", tMs: t1, x: cx, y: cy, button: 0 });
      cirroEvents.push({ type: "click", source_ms: t1, position: { x: cx, y: cy }, button: "left" });
      const cr = clampRect(rect);
      if (cr) highlights.push({ startMs: Math.max(0, t0 - 250), endMs: t1 + 1150, rect: cr });
      await sleep(450);
    };
    const scrollToY = async (ty, steps = 14) => {
      const sy = Number(await evalJs(cdp, "window.scrollY || 0").catch(() => 0)) || 0;
      cirroEvents.push({ type: "scroll", source_ms: nowMs(), position: { x: curX, y: curY } });
      for (let s = 1; s <= steps; s++) {
        const p = s / steps, ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        await evalJs(cdp, `window.scrollTo(0,${Math.round(sy + (ty - sy) * ease)})`).catch(() => {});
        await sleep(45);
      }
    };
    const queryTarget = (sel) => evalJs(cdp, `(() => {
      const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), rect: { left: r.left, top: r.top, width: r.width, height: r.height } } : null;
    })()`).catch(() => null);

    const introStart = nowMs();
    await sleep(1100);
    if (Array.isArray(actions) && actions.length > 0) {
      for (const act of actions) {
        const b0 = nowMs();
        if (act.type === "wait") await sleep(Number(act.ms) || 800);
        else if (act.type === "scroll") { await scrollToY(Number(act.y) || 400); await sleep(450); }
        else if (act.type === "hover" && act.selector) {
          const pt = await queryTarget(act.selector);
          if (pt) { await moveTo(pt.x, pt.y); const cr = clampRect(pt.rect); if (cr) highlights.push({ startMs: Math.max(0, nowMs() - 150), endMs: nowMs() + 1200, rect: cr }); await sleep(Number(act.ms) || 700); }
        } else if (act.type === "click" && act.selector) {
          const pt = await queryTarget(act.selector); if (pt) await clickAt(pt.x, pt.y, pt.rect);
        } else if (act.type === "fill" && act.selector) {
          const pt = await queryTarget(act.selector); if (pt) await clickAt(pt.x, pt.y, pt.rect);
          const text = String(act.text || "");
          if (text) {
            const ts = nowMs();
            for (const ch of text) { await cdp.send("Input.dispatchKeyEvent", { type: "char", text: ch }); await sleep(45); }
            cirroEvents.push({ type: "typing", source_ms: ts, display: act.protected ? { mode: "protected" } : act.safeText ? { mode: "text", text } : { mode: "count", characters: text.length } });
          }
          await sleep(300);
        } else if (act.type === "navigate" && act.url) {
          await cdp.send("Page.navigate", { url: act.url }); await sleep(1200);
          await evalJs(cdp, rawForCirro ? HIDE_CURSOR_SCRIPT : CURSOR_SCRIPT).catch(() => {});
        }
        if (act.caption) beats.push({ startMs: b0, endMs: Math.max(b0 + 900, nowMs()), caption: String(act.caption) });
      }
    } else {
      beats.push({ startMs: introStart, endMs: nowMs() + 300, caption: "Open the preview page" });
      const layout = await evalJs(cdp, `(() => {
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const c = [...document.querySelectorAll('a[href],button,[role="tab"],[role="button"],input')].map(el => {
          const r = el.getBoundingClientRect(), st = getComputedStyle(el);
          return st.visibility !== "hidden" && st.opacity !== "0" && r.width >= 24 && r.height >= 20 && r.top >= 12 && r.bottom <= window.innerHeight - 12 && r.left >= 0 && r.right <= window.innerWidth
            ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), rect: { left: r.left, top: r.top, width: r.width, height: r.height }, text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 40) } : null;
        }).filter(Boolean);
        return { maxScroll, first: c[0] || null, second: c[1] || null };
      })()`).catch(() => ({ maxScroll: 0, first: null, second: null }));
      if (layout?.first) {
        const b0 = nowMs(); await moveTo(layout.first.x, layout.first.y);
        const cr = clampRect(layout.first.rect); if (cr) highlights.push({ startMs: b0, endMs: nowMs() + 900, rect: cr });
        await sleep(650);
        beats.push({ startMs: b0, endMs: nowMs(), caption: layout.first.text ? `Inspect ${layout.first.text}` : "Inspect the primary control" });
      }
      if (layout?.maxScroll > 120) {
        const s0 = nowMs(); await scrollToY(Math.min(layout.maxScroll, Math.round(height * 0.72))); await sleep(950);
        beats.push({ startMs: s0, endMs: nowMs(), caption: "Scroll through the updated layout" });
        const r0 = nowMs(); await scrollToY(0, 12); await sleep(750);
        beats.push({ startMs: r0, endMs: nowMs(), caption: "Return to the top view" });
      } else {
        if (layout?.second) { await moveTo(layout.second.x, layout.second.y); await sleep(800); }
        await sleep(1000);
      }
    }
    recording = false;
    await captureLoop;
  } finally {
    cdp.close();
    try { proc.kill("SIGTERM"); } catch {}
    rmSync(profileDir, { recursive: true, force: true });
  }
  if (!frames.length) throw new Error(`No frames captured from ${url}.`);

  const lines = frames.flatMap((cur, i) => [
    `file '${join(framesDir, cur.file).replace(/'/g, "'\\''")}'`,
    `duration ${(frames[i + 1] ? Math.max(0.03, (frames[i + 1].tsMs - cur.tsMs) / 1000) : 0.4).toFixed(4)}`,
  ]);
  lines.push(`file '${join(framesDir, frames.at(-1).file).replace(/'/g, "'\\''")}'`);
  const listPath = join(outDir, "frames.ffconcat");
  writeFileSync(listPath, lines.join("\n") + "\n", "utf8");
  const mp4Path = join(outDir, "walkthrough.mp4");
  const res = spawnSync(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listPath,
    "-vf", `fps=${fps},scale=trunc(iw/2)*2:trunc(ih/2)*2`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4Path,
  ], { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`ffmpeg walkthrough encode failed: ${(res.stderr || res.stdout || "").slice(-600)}`);

  const journal = {
    url, width, height, fps, rawForCirro: Boolean(rawForCirro),
    platform: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
    frameCount: frames.length, durationMs: frames.at(-1).tsMs + 400, mp4Path, events, cirroEvents, highlights, beats,
  };
  writeFileSync(join(outDir, "events.json"), JSON.stringify(journal, null, 2) + "\n", "utf8");
  return journal;
}

if (import.meta.url === `file://${resolve(process.argv[1] || "")}`) {
  const { opts, flags } = parseArgs(process.argv.slice(2));
  if (!opts.url || !(opts["out-dir"] || opts.out)) {
    console.error("Usage: capture-walkthrough.mjs --url <url> --out-dir <dir> [--viewport 1280x800] [--actions actions.json] [--raw-for-cirro] [--color-scheme dark|light]");
    process.exit(1);
  }
  const [wStr, hStr] = (opts.viewport || "1280x800").split("x");
  const result = await recordWalkthrough({
    url: opts.url, outDir: resolve(opts["out-dir"] || opts.out),
    width: Number(wStr) || 1280, height: Number(hStr) || 800, fps: Number(opts.fps) || 24,
    actions: opts.actions ? JSON.parse(readFileSync(resolve(opts.actions), "utf8")) : null,
    rawForCirro: flags.has("raw-for-cirro"), colorScheme: opts["color-scheme"] || null,
  });
  console.log(JSON.stringify(result, null, 2));
}
