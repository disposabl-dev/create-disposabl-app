#!/usr/bin/env bun
/**
 * Disposabl Verification Video Composer & PR Publisher.
 *
 * Produces a clean, 5–30 second verification video (HD MP4 + inline GitHub-playable WebP/GIF)
 * tailored to the type of change:
 *   - before-after : Side-by-side Before vs After across every affected platform
 *   - feature      : Short product launch demo showcasing the new feature
 *   - backend      : Animated visual summary of architecture, before/after behavior, and checks
 *
 * Subcommands:
 *   cirro-status
 *   cirro-install
 *   cirro-render --recording <file> [--events <events.json>] [--screenplay <file.json>] --out-dir <dir> [--caption <text>] [--accent <#hex>] [--fps 24]
 *   codex-capture --url <url> --out-dir <dir> [--before-url <url>] [--pr <num>] [--task <text>] [--repo <owner/repo>] [--publish]
 *   walkthrough  --url <url> [--before-url <url>] --out-dir <dir> [--title <t>] [--subtitle <s>] [--actions <json>] [--viewport WxH] [--desktop-only] [--no-cirro]
 *   compose      --manifest <json> --out-dir <dir>
 *   from-e2e     --before-dir <dir> --after-dir <dir> --out-dir <dir> [--title <t>] [--subtitle <s>]
 *   publish      --pr <num> (--dir <dir> | --video <file> | --before-video <file> --after-video <file>) [--preview-url <url>] [--repo <owner/repo>] [--sha <sha>] [--only-if-missing] [--dry-run]
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 24;
const MIN_DURATION = 5;
const MAX_DURATION = 30;
const MAX_INLINE_BYTES = 8 * 1024 * 1024; // stay safely under GitHub Camo's 10 MB limit

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  const flags = new Set();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith("--")) {
      flags.add(key);
    } else {
      opts[key] = next;
      i++;
    }
  }
  return { cmd, opts, flags };
}

function run(bin, args, options = {}) {
  const res = spawnSync(bin, args, { encoding: "utf8", ...options });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim().slice(-1200);
    throw new Error(`${bin} ${args.slice(0, 4).join(" ")} failed (exit ${res.status}): ${detail}`);
  }
  return (res.stdout || "").trim();
}

function which(bin) {
  const res = spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" });
  if (res.status === 0) {
    const first = (res.stdout || "").trim().split(/\r?\n/)[0];
    if (first && existsSync(first)) return first;
  }
  return null;
}

function ensureFfmpeg() {
  let ffmpeg = which("ffmpeg");
  if (ffmpeg) return ffmpeg;
  // Auto-install on headless Linux (Boat / CI) when sudo apt-get is available.
  if (process.platform === "linux") {
    const apt = spawnSync("sudo", ["-n", "apt-get", "update", "-qq"], { stdio: "ignore" });
    if (apt.status === 0) {
      spawnSync("sudo", ["-n", "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "-qq", "--no-install-recommends", "ffmpeg"], { stdio: "ignore" });
      ffmpeg = which("ffmpeg");
      if (ffmpeg) return ffmpeg;
    }
  }
  throw new Error("ffmpeg is required to compose verification videos but was not found in PATH.");
}

function findChrome() {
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
  // Check Playwright cached browsers (Boat / CI)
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

function hasWebpEncoder(ffmpeg) {
  const res = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8" });
  const out = res.stdout || "";
  if (/\blibwebp_anim\b/.test(out)) return "libwebp_anim";
  if (/\blibwebp\b/.test(out)) return "libwebp";
  return null;
}

function probeDuration(file) {
  const ffprobe = which("ffprobe");
  if (!ffprobe) return null;
  const res = spawnSync(ffprobe, [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    file,
  ], { encoding: "utf8" });
  const val = Number.parseFloat((res.stdout || "").trim());
  return Number.isFinite(val) && val > 0 ? val : null;
}

function isVideoFile(file) {
  return /\.(mp4|webm|mov|mkv|m4v)$/i.test(file || "");
}

function isImageFile(file) {
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(file || "");
}

function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function imageDataUri(filePath) {
  const abs = resolve(filePath);
  const ext = extname(abs).toLowerCase();
  const mime = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg"
    : ext === ".webp" ? "image/webp"
      : ext === ".gif" ? "image/gif"
        : "image/png";
  return `data:${mime};base64,${readFileSync(abs).toString("base64")}`;
}

function renderHtmlToPng(chrome, html, outPng, workDir, width = WIDTH, height = HEIGHT, transparent = false) {
  const htmlPath = join(workDir, `slide-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.html`);
  writeFileSync(htmlPath, html, "utf8");
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    `--window-size=${width},${height}`,
    `--screenshot=${outPng}`,
  ];
  if (transparent) args.push("--default-background-color=00000000");
  args.push(`file://${htmlPath}`);
  const res = spawnSync(chrome, args, { encoding: "utf8", timeout: 25_000 });
  if (res.status !== 0 || !existsSync(outPng)) {
    // Retry with legacy --headless if --headless=new isn't supported on older Chromium
    const fallbackArgs = args.map(a => a === "--headless=new" ? "--headless" : a);
    const res2 = spawnSync(chrome, fallbackArgs, { encoding: "utf8", timeout: 25_000 });
    if (res2.status !== 0 || !existsSync(outPng)) {
      throw new Error(`Chrome screenshot failed: ${(res2.stderr || res.stderr || "").slice(-400)}`);
    }
  }
}

const BASE_CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif;
  background: #000000; color: #f5f5f7; -webkit-font-smoothing: antialiased;
}
.canvas {
  width: ${WIDTH}px; height: ${HEIGHT}px; position: relative;
  display: flex; flex-direction: column; padding: 26px 34px 22px;
  background: radial-gradient(ellipse 80% 60% at 50% 0%, #14171a 0%, #050607 62%, #000000 100%);
}
.topbar {
  display: flex; align-items: center; justify-content: space-between;
  height: 36px; margin-bottom: 14px;
}
.brand-group { display: flex; align-items: center; gap: 10px; }
.pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 12px; border-radius: 999px; font-size: 13px; font-weight: 600;
  letter-spacing: 0.01em; border: 1px solid rgba(255,255,255,0.14);
  background: rgba(255,255,255,0.06); color: #f5f5f7;
}
.pill-accent {
  background: rgba(52, 211, 153, 0.14); border-color: rgba(52, 211, 153, 0.42); color: #6ee7b7;
}
.pill-before {
  background: rgba(248, 113, 113, 0.14); border-color: rgba(248, 113, 113, 0.4); color: #fca5a5;
}
.pill-after {
  background: rgba(52, 211, 153, 0.16); border-color: rgba(52, 211, 153, 0.48); color: #6ee7b7;
}
.step-counter { font-size: 13px; font-weight: 600; color: rgba(255,255,255,0.55); font-variant-numeric: tabular-nums; }
.footer {
  margin-top: 14px; display: flex; flex-direction: column; gap: 9px;
}
.caption-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.caption { font-size: 15px; font-weight: 500; color: rgba(255,255,255,0.82); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.url-tag { font-size: 12px; color: rgba(255,255,255,0.45); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.progress-track { width: 100%; height: 3px; border-radius: 99px; background: rgba(255,255,255,0.1); overflow: hidden; }
.progress-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #34d399, #60a5fa); }
`;

function titleCardHtml({ mode, title, subtitle, platforms, previewUrl }) {
  const badge = mode === "feature" ? "FEATURE DEMO" : mode === "backend" ? "BACKEND PROOF" : "BEFORE / AFTER";
  const chips = (platforms || []).slice(0, 8)
    .map(p => `<span class="pill">${escHtml(p)}</span>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
  .hero { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 18px; padding: 0 70px; }
  h1 { font-size: 48px; line-height: 1.12; font-weight: 750; letter-spacing: -0.03em; color: #ffffff; max-width: 980px; }
  .sub { font-size: 20px; line-height: 1.4; color: rgba(255,255,255,0.68); max-width: 820px; }
  .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 8px; }
  </style></head><body><div class="canvas">
    <div class="hero">
      <span class="pill pill-accent">${escHtml(badge)}</span>
      <h1>${escHtml(title)}</h1>
      ${subtitle ? `<div class="sub">${escHtml(subtitle)}</div>` : ""}
      ${chips ? `<div class="chips">${chips}</div>` : ""}
    </div>
    <div class="footer">
      <div class="caption-row">
        <div class="caption">Verified on real builds</div>
        ${previewUrl ? `<div class="url-tag">${escHtml(previewUrl)}</div>` : ""}
      </div>
      <div class="progress-track"><div class="progress-fill" style="width: 6%"></div></div>
    </div>
  </div></body></html>`;
}

function beforeAfterSlideHtml({ platform, caption, beforeUri, afterUri, beforeLabel, afterLabel, stepIdx, totalSteps, previewUrl }) {
  const pct = Math.round(((stepIdx + 1) / Math.max(1, totalSteps)) * 100);
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
  .grid { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  .pane {
    min-height: 0; display: flex; flex-direction: column; gap: 10px;
    background: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.12);
    border-radius: 16px; padding: 12px;
  }
  .pane.after { border-color: rgba(52, 211, 153, 0.35); background: rgba(52, 211, 153, 0.03); }
  .pane-head { display: flex; align-items: center; justify-content: space-between; height: 26px; }
  .frame {
    flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center;
    background: #050506; border-radius: 10px; overflow: hidden; border: 1px solid rgba(255,255,255,0.07);
  }
  .frame img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; border-radius: 6px; box-shadow: 0 0 0 1px rgba(255,255,255,0.14); }
  </style></head><body><div class="canvas">
    <div class="topbar">
      <div class="brand-group">
        <span class="pill">${escHtml(platform)}</span>
        <span class="pill pill-accent">Before vs After</span>
      </div>
      <div class="step-counter">${stepIdx + 1} / ${totalSteps}</div>
    </div>
    <div class="grid">
      <div class="pane before">
        <div class="pane-head"><span class="pill pill-before">${escHtml(beforeLabel || "BEFORE")}</span></div>
        <div class="frame"><img src="${beforeUri}" /></div>
      </div>
      <div class="pane after">
        <div class="pane-head"><span class="pill pill-after">${escHtml(afterLabel || "AFTER")}</span></div>
        <div class="frame"><img src="${afterUri}" /></div>
      </div>
    </div>
    <div class="footer">
      <div class="caption-row">
        <div class="caption">${escHtml(caption || `${platform} before and after comparison`)}</div>
        ${previewUrl ? `<div class="url-tag">${escHtml(previewUrl)}</div>` : ""}
      </div>
      <div class="progress-track"><div class="progress-fill" style="width: ${pct}%"></div></div>
    </div>
  </div></body></html>`;
}

function singleImageSlideHtml({ platform, badge, caption, imageUri, stepIdx, totalSteps, previewUrl }) {
  const pct = Math.round(((stepIdx + 1) / Math.max(1, totalSteps)) * 100);
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
  .stage {
    flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center;
    background: #050506; border-radius: 16px; border: 1px solid rgba(255,255,255,0.12);
    overflow: hidden; padding: 10px;
  }
  .stage img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 10px; display: block; }
  </style></head><body><div class="canvas">
    <div class="topbar">
      <div class="brand-group">
        <span class="pill">${escHtml(platform)}</span>
        ${badge ? `<span class="pill pill-accent">${escHtml(badge)}</span>` : ""}
      </div>
      <div class="step-counter">${stepIdx + 1} / ${totalSteps}</div>
    </div>
    <div class="stage"><img src="${imageUri}" /></div>
    <div class="footer">
      <div class="caption-row">
        <div class="caption">${escHtml(caption || platform)}</div>
        ${previewUrl ? `<div class="url-tag">${escHtml(previewUrl)}</div>` : ""}
      </div>
      <div class="progress-track"><div class="progress-fill" style="width: ${pct}%"></div></div>
    </div>
  </div></body></html>`;
}

function videoHudOverlayHtml({ platform, badge, caption, stepIdx, totalSteps, splitLabels }) {
  const pct = Math.round(((stepIdx + 1) / Math.max(1, totalSteps)) * 100);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; background: transparent;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif; color: #f5f5f7; }
  .hud { width: ${WIDTH}px; height: ${HEIGHT}px; display: flex; flex-direction: column; justify-content: space-between; padding: 16px 24px 14px; }
  .top { display: flex; align-items: center; justify-content: space-between; }
  .group { display: flex; gap: 8px; align-items: center; }
  .pill { display: inline-flex; align-items: center; padding: 5px 12px; border-radius: 999px; font-size: 13px; font-weight: 650;
    background: rgba(0,0,0,0.78); border: 1px solid rgba(255,255,255,0.2); color: #ffffff; backdrop-filter: blur(8px); }
  .pill-accent { border-color: rgba(52,211,153,0.55); color: #6ee7b7; }
  .pill-before { border-color: rgba(248,113,113,0.55); color: #fca5a5; }
  .split { display: flex; justify-content: space-between; padding: 0 12px; margin-top: 8px; }
  .bottom { display: flex; flex-direction: column; gap: 8px; background: linear-gradient(180deg, transparent, rgba(0,0,0,0.85) 35%); padding: 14px 16px 6px; margin: 0 -24px -14px; }
  .cap { font-size: 15px; font-weight: 550; color: #ffffff; text-shadow: 0 1px 4px rgba(0,0,0,0.8); }
  .track { width: 100%; height: 3px; border-radius: 99px; background: rgba(255,255,255,0.18); overflow: hidden; }
  .fill { height: 100%; background: linear-gradient(90deg, #34d399, #60a5fa); width: ${pct}%; }
  </style></head><body><div class="hud">
    <div>
      <div class="top">
        <div class="group">
          <span class="pill">${escHtml(platform)}</span>
          ${badge ? `<span class="pill pill-accent">${escHtml(badge)}</span>` : ""}
        </div>
        <span class="pill">${stepIdx + 1} / ${totalSteps}</span>
      </div>
      ${splitLabels ? `<div class="split"><span class="pill pill-before">${escHtml(splitLabels[0])}</span><span class="pill pill-accent">${escHtml(splitLabels[1])}</span></div>` : ""}
    </div>
    <div class="bottom">
      <div class="cap">${escHtml(caption || platform)}</div>
      <div class="track"><div class="fill"></div></div>
    </div>
  </div></body></html>`;
}

function backendSlideHtml({ title, subtitle, beat, totalBeats, flow, metrics, checks, previewUrl }) {
  const pct = Math.round(((beat + 1) / Math.max(1, totalBeats)) * 100);
  const activeFlowCount = beat === 0 ? 1 : beat === 1 ? Math.ceil((flow?.length || 1) / 2) : (flow?.length || 0);
  const flowHtml = (flow || []).map((step, i) => {
    const active = i < activeFlowCount;
    return `<div class="node ${active ? "active" : ""}">
      <div class="node-idx">${i + 1}</div>
      <div class="node-label">${escHtml(step)}</div>
    </div>${i < flow.length - 1 ? `<div class="arrow ${active ? "active" : ""}">→</div>` : ""}`;
  }).join("");
  const metricsHtml = (metrics || []).map(m => `
    <div class="metric-card">
      <div class="metric-label">${escHtml(m.label)}</div>
      <div class="metric-diff">
        <span class="before-val">${escHtml(m.before)}</span>
        <span class="arrow-sm">→</span>
        <span class="after-val">${escHtml(m.after)}</span>
      </div>
    </div>`).join("");
  const checksHtml = (checks || []).map(c => `<div class="check-row"><span class="dot"></span>${escHtml(c)}</div>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
  .body-wrap { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 22px; padding: 10px 16px; }
  .flow { display: flex; align-items: center; justify-content: center; gap: 14px; flex-wrap: nowrap; }
  .node { display: flex; align-items: center; gap: 10px; padding: 14px 18px; border-radius: 14px;
    background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.12); opacity: 0.35; }
  .node.active { opacity: 1; border-color: rgba(52,211,153,0.5); background: rgba(52,211,153,0.08); box-shadow: 0 0 28px rgba(52,211,153,0.12); }
  .node-idx { width: 24px; height: 24px; border-radius: 999px; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; background: rgba(255,255,255,0.12); }
  .node.active .node-idx { background: #34d399; color: #052e16; }
  .node-label { font-size: 15px; font-weight: 600; color: #ffffff; }
  .arrow { font-size: 20px; color: rgba(255,255,255,0.2); font-weight: 700; }
  .arrow.active { color: #34d399; }
  .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; }
  .metric-card { padding: 16px 18px; border-radius: 14px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.12); display: flex; flex-direction: column; gap: 8px; }
  .metric-label { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: rgba(255,255,255,0.55); font-weight: 650; }
  .metric-diff { display: flex; align-items: center; gap: 10px; font-size: 16px; font-weight: 600; flex-wrap: wrap; }
  .before-val { color: #fca5a5; text-decoration: line-through; opacity: 0.85; }
  .after-val { color: #6ee7b7; }
  .arrow-sm { color: rgba(255,255,255,0.4); }
  .checks { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; }
  .check-row { display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px; border-radius: 10px;
    background: rgba(52,211,153,0.1); border: 1px solid rgba(52,211,153,0.35); color: #d1fae5; font-size: 14px; font-weight: 550; }
  .dot { width: 8px; height: 8px; border-radius: 999px; background: #34d399; }
  </style></head><body><div class="canvas">
    <div class="topbar">
      <div class="brand-group">
        <span class="pill pill-accent">Backend Visualization</span>
        <span class="pill">${escHtml(title)}</span>
      </div>
      <div class="step-counter">${beat + 1} / ${totalBeats}</div>
    </div>
    <div class="body-wrap">
      ${flowHtml ? `<div class="flow">${flowHtml}</div>` : ""}
      ${beat >= 1 && metricsHtml ? `<div class="metrics">${metricsHtml}</div>` : ""}
      ${beat >= 2 && checksHtml ? `<div class="checks">${checksHtml}</div>` : ""}
    </div>
    <div class="footer">
      <div class="caption-row">
        <div class="caption">${escHtml(subtitle || title)}</div>
        ${previewUrl ? `<div class="url-tag">${escHtml(previewUrl)}</div>` : ""}
      </div>
      <div class="progress-track"><div class="progress-fill" style="width: ${pct}%"></div></div>
    </div>
  </div></body></html>`;
}

function pngToClip(ffmpeg, pngPath, durationSec, outMp4) {
  run(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-loop", "1",
    "-i", pngPath,
    "-t", durationSec.toFixed(2),
    "-vf", `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${FPS},format=yuv420p`,
    "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
    outMp4,
  ]);
}

function videoToClip(ffmpeg, inVideo, targetDuration, outMp4, overlayPng = null) {
  const srcDur = probeDuration(inVideo) ?? targetDuration;
  const speed = srcDur > targetDuration ? srcDur / targetDuration : 1;
  const setpts = speed > 1.05 ? `setpts=PTS/${speed.toFixed(3)},` : "";
  const dur = Math.min(targetDuration, srcDur / speed);
  const baseFilter = `${setpts}scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${FPS}`;
  if (overlayPng) {
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", inVideo,
      "-i", overlayPng,
      "-t", dur.toFixed(2),
      "-filter_complex", `[0:v]${baseFilter}[v];[v][1:v]overlay=0:0,format=yuv420p[out]`,
      "-map", "[out]", "-an",
      "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
      outMp4,
    ]);
  } else {
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", inVideo,
      "-t", dur.toFixed(2),
      "-vf", `${baseFilter},format=yuv420p`, "-an",
      "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
      outMp4,
    ]);
  }
  return dur;
}

function splitVideosToClip(ffmpeg, beforeVid, afterVid, targetDuration, outMp4, overlayPng = null) {
  const halfW = Math.floor(WIDTH / 2);
  const d1 = probeDuration(beforeVid) ?? targetDuration;
  const d2 = probeDuration(afterVid) ?? targetDuration;
  const maxSrc = Math.max(d1, d2);
  const speed = maxSrc > targetDuration ? maxSrc / targetDuration : 1;
  const setpts = speed > 1.05 ? `setpts=PTS/${speed.toFixed(3)},` : "";
  const dur = Math.min(targetDuration, maxSrc / speed);
  const left = `[0:v]${setpts}scale=${halfW}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${halfW}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${FPS}[l]`;
  const right = `[1:v]${setpts}scale=${WIDTH - halfW}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH - halfW}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${FPS}[r]`;
  if (overlayPng) {
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", beforeVid, "-i", afterVid, "-i", overlayPng,
      "-t", dur.toFixed(2),
      "-filter_complex", `${left};${right};[l][r]hstack=inputs=2[s];[s][2:v]overlay=0:0,format=yuv420p[out]`,
      "-map", "[out]", "-an",
      "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
      outMp4,
    ]);
  } else {
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", beforeVid, "-i", afterVid,
      "-t", dur.toFixed(2),
      "-filter_complex", `${left};${right};[l][r]hstack=inputs=2,format=yuv420p[out]`,
      "-map", "[out]", "-an",
      "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
      outMp4,
    ]);
  }
  return dur;
}

function pureFfmpegSplitImages(ffmpeg, beforeImg, afterImg, durationSec, outMp4) {
  const halfW = Math.floor(WIDTH / 2);
  run(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-loop", "1", "-t", durationSec.toFixed(2), "-i", beforeImg,
    "-loop", "1", "-t", durationSec.toFixed(2), "-i", afterImg,
    "-filter_complex",
    `[0:v]scale=${halfW}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${halfW}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black[l];` +
    `[1:v]scale=${WIDTH - halfW}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH - halfW}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black[r];` +
    `[l][r]hstack=inputs=2,fps=${FPS},format=yuv420p[out]`,
    "-map", "[out]",
    "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
    outMp4,
  ]);
}

function concatClips(ffmpeg, segments, outMp4, workDir) {
  if (segments.length === 1) {
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", segments[0].path,
      "-c", "copy", "-movflags", "+faststart",
      outMp4,
    ]);
    return segments[0].duration;
  }
  const fade = 0.25;
  const canFade = segments.every(s => s.duration > fade * 2.5) && segments.length <= 12;
  if (canFade) {
    const inputs = segments.flatMap(s => ["-i", s.path]);
    const filters = [];
    let offset = segments[0].duration - fade;
    let prev = "[0:v]";
    for (let i = 1; i < segments.length; i++) {
      const out = i === segments.length - 1 ? "[vout]" : `[x${i}]`;
      filters.push(`${prev}[${i}:v]xfade=transition=fade:duration=${fade}:offset=${offset.toFixed(2)}${out}`);
      prev = out;
      offset += segments[i].duration - fade;
    }
    const res = spawnSync(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      ...inputs,
      "-filter_complex", filters.join(";"),
      "-map", "[vout]",
      "-c:v", "libx264", "-preset", "fast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      outMp4,
    ], { encoding: "utf8" });
    if (res.status === 0 && existsSync(outMp4)) {
      return probeDuration(outMp4) ?? offset + fade;
    }
  }
  const listFile = join(workDir, "concat.txt");
  writeFileSync(listFile, segments.map(s => `file '${s.path.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
  run(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "concat", "-safe", "0", "-i", listFile,
    "-c:v", "libx264", "-preset", "fast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    outMp4,
  ]);
  return probeDuration(outMp4) ?? segments.reduce((a, b) => a + b.duration, 0);
}

function exportInlineAnimation(ffmpeg, mp4Path, outDir, workDir) {
  const webpEnc = hasWebpEncoder(ffmpeg);
  if (webpEnc) {
    const outWebp = join(outDir, "verify.webp");
    for (const [scaleW, fps, q] of [[840, 8, 74], [720, 7, 66], [600, 6, 58]]) {
      run(ffmpeg, [
        "-y", "-hide_banner", "-loglevel", "error",
        "-i", mp4Path,
        "-vf", `fps=${fps},scale=${scaleW}:-2:flags=lanczos`,
        "-c:v", webpEnc, "-lossless", "0", "-compression_level", "4", "-q:v", String(q), "-loop", "0",
        outWebp,
      ]);
      if (statSync(outWebp).size <= MAX_INLINE_BYTES) {
        return { file: "verify.webp", path: outWebp, bytes: statSync(outWebp).size };
      }
    }
    return { file: "verify.webp", path: outWebp, bytes: statSync(outWebp).size };
  }
  // Palette-optimized GIF fallback when ffmpeg lacks libwebp
  const outGif = join(outDir, "verify.gif");
  const palette = join(workDir, "palette.png");
  for (const [scaleW, fps, colors] of [[800, 8, 192], [680, 6, 160], [560, 5, 128]]) {
    const vf = `fps=${fps},scale=${scaleW}:-2:flags=lanczos`;
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", mp4Path,
      "-vf", `${vf},palettegen=max_colors=${colors}:stats_mode=diff`,
      palette,
    ]);
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", mp4Path, "-i", palette,
      "-lavfi", `${vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
      "-loop", "0",
      outGif,
    ]);
    if (statSync(outGif).size <= MAX_INLINE_BYTES) {
      return { file: "verify.gif", path: outGif, bytes: statSync(outGif).size };
    }
  }
  return { file: "verify.gif", path: outGif, bytes: statSync(outGif).size };
}

function compose(manifest, outDir) {
  const ffmpeg = ensureFfmpeg();
  const chrome = findChrome();
  mkdirSync(outDir, { recursive: true });
  const workDir = mkdtempSync(join(tmpdir(), "disposabl-proof-video-"));
  try {
    const mode = manifest.mode || "before-after";
    const title = manifest.title || "Verification Proof";
    const subtitle = manifest.subtitle || "";
    const previewUrl = manifest.previewUrl || "";
    const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
    const platforms = [...new Set(scenes.map(s => s.platform).filter(Boolean))];
    const segments = [];

    // Compute per-scene duration budget so total stays within 5–30 seconds.
    const titleDur = chrome ? 1.8 : 0;
    const contentCount = mode === "backend" && scenes.length === 0 ? 3 : Math.max(1, scenes.length);
    const available = MAX_DURATION - titleDur - (mode === "feature" && chrome ? 1.5 : 0);
    const defaultPerScene = Math.max(
      Math.min(4.2, available / contentCount),
      Math.max(2.2, (MIN_DURATION - titleDur) / contentCount),
    );

    if (chrome) {
      const titlePng = join(workDir, "00-title.png");
      renderHtmlToPng(chrome, titleCardHtml({
        mode,
        title,
        subtitle,
        platforms: platforms.length ? platforms : (mode === "backend" ? ["Backend", "API", "Tests"] : []),
        previewUrl,
      }), titlePng, workDir);
      const titleMp4 = join(workDir, "00-title.mp4");
      pngToClip(ffmpeg, titlePng, titleDur, titleMp4);
      segments.push({ path: titleMp4, duration: titleDur });
    }

    if (mode === "backend" && scenes.length === 0) {
      const b = manifest.backend || {};
      const beats = 3;
      const perBeat = Math.min(4.0, Math.max(2.5, (10 - titleDur) / beats));
      for (let i = 0; i < beats; i++) {
        if (!chrome) throw new Error("Backend visualization mode requires Chrome/Chromium or pre-rendered scene images.");
        const png = join(workDir, `backend-${i}.png`);
        renderHtmlToPng(chrome, backendSlideHtml({
          title,
          subtitle: b.summary || subtitle,
          beat: i,
          totalBeats: beats,
          flow: b.flow || ["Request", "Updated Logic", "Verified Result"],
          metrics: b.metrics || [],
          checks: b.checks || [],
          previewUrl,
        }), png, workDir);
        const mp4 = join(workDir, `backend-${i}.mp4`);
        pngToClip(ffmpeg, png, perBeat, mp4);
        segments.push({ path: mp4, duration: perBeat });
      }
    } else {
      const totalRequested = scenes.reduce((sum, s) => sum + (Number(s.duration) || defaultPerScene), 0);
      const scaleFactor = totalRequested > available ? available / totalRequested : 1;

      for (let idx = 0; idx < scenes.length; idx++) {
        const s = scenes[idx];
        const platform = s.platform || `Scene ${idx + 1}`;
        const caption = s.caption || "";
        const targetDur = Math.max(2.0, (Number(s.duration) || defaultPerScene) * scaleFactor);
        const segMp4 = join(workDir, `scene-${String(idx).padStart(2, "0")}.mp4`);

        if (s.before && s.after) {
          const bPath = resolve(s.before);
          const aPath = resolve(s.after);
          if (!existsSync(bPath) || !existsSync(aPath)) {
            throw new Error(`Missing before/after asset for "${platform}": ${bPath} / ${aPath}`);
          }
          if (isVideoFile(bPath) && isVideoFile(aPath)) {
            let hudPng = null;
            if (chrome) {
              hudPng = join(workDir, `hud-${idx}.png`);
              renderHtmlToPng(chrome, videoHudOverlayHtml({
                platform,
                badge: "Before vs After",
                caption,
                stepIdx: idx,
                totalSteps: scenes.length,
                splitLabels: [s.beforeLabel || "BEFORE", s.afterLabel || "AFTER"],
              }), hudPng, workDir, WIDTH, HEIGHT, true);
            }
            const actualDur = splitVideosToClip(ffmpeg, bPath, aPath, targetDur, segMp4, hudPng);
            segments.push({ path: segMp4, duration: actualDur });
          } else {
            if (chrome) {
              const png = join(workDir, `scene-${idx}.png`);
              renderHtmlToPng(chrome, beforeAfterSlideHtml({
                platform,
                caption,
                beforeUri: imageDataUri(bPath),
                afterUri: imageDataUri(aPath),
                beforeLabel: s.beforeLabel,
                afterLabel: s.afterLabel,
                stepIdx: idx,
                totalSteps: scenes.length,
                previewUrl,
              }), png, workDir);
              pngToClip(ffmpeg, png, targetDur, segMp4);
            } else {
              pureFfmpegSplitImages(ffmpeg, bPath, aPath, targetDur, segMp4);
            }
            segments.push({ path: segMp4, duration: targetDur });
          }
        } else if (s.clip) {
          const cPath = resolve(s.clip);
          if (!existsSync(cPath)) throw new Error(`Missing clip for "${platform}": ${cPath}`);
          let hudPng = null;
          if (chrome) {
            hudPng = join(workDir, `hud-${idx}.png`);
            renderHtmlToPng(chrome, videoHudOverlayHtml({
              platform,
              badge: mode === "feature" ? "Live Demo" : s.badge || "",
              caption,
              stepIdx: idx,
              totalSteps: scenes.length,
            }), hudPng, workDir, WIDTH, HEIGHT, true);
          }
          const actualDur = videoToClip(ffmpeg, cPath, targetDur, segMp4, hudPng);
          segments.push({ path: segMp4, duration: actualDur });
        } else if (s.image) {
          const iPath = resolve(s.image);
          if (!existsSync(iPath)) throw new Error(`Missing image for "${platform}": ${iPath}`);
          if (chrome) {
            const png = join(workDir, `scene-${idx}.png`);
            renderHtmlToPng(chrome, singleImageSlideHtml({
              platform,
              badge: mode === "feature" ? "Demo" : s.badge || "",
              caption,
              imageUri: imageDataUri(iPath),
              stepIdx: idx,
              totalSteps: scenes.length,
              previewUrl,
            }), png, workDir);
            pngToClip(ffmpeg, png, targetDur, segMp4);
          } else {
            pngToClip(ffmpeg, iPath, targetDur, segMp4);
          }
          segments.push({ path: segMp4, duration: targetDur });
        } else {
          throw new Error(`Scene "${platform}" must provide { before, after }, { clip }, or { image }.`);
        }
      }
    }

    if (segments.length === 0) {
      throw new Error("No scenes were produced. Provide at least one scene or backend visualization spec.");
    }

    const mp4Path = join(outDir, "verify.mp4");
    const durationSec = Number(concatClips(ffmpeg, segments, mp4Path, workDir).toFixed(1));
    const inline = exportInlineAnimation(ffmpeg, mp4Path, outDir, workDir);
    const posterPath = join(outDir, "verify.poster.png");
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-ss", Math.min(2.0, Math.max(0.2, durationSec / 3)).toFixed(2),
      "-i", mp4Path, "-vframes", "1", posterPath,
    ]);

    const result = {
      mode,
      title,
      subtitle,
      previewUrl,
      durationSec,
      width: WIDTH,
      height: HEIGHT,
      platforms,
      mp4File: "verify.mp4",
      mp4Bytes: statSync(mp4Path).size,
      inlineFile: inline.file,
      inlineBytes: inline.bytes,
      posterFile: "verify.poster.png",
    };
    writeFileSync(join(outDir, "verify.json"), JSON.stringify(result, null, 2) + "\n");
    return result;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function buildManifestFromE2e(beforeDir, afterDir, opts) {
  const beforeFiles = walkFiles(beforeDir).filter(f => isImageFile(f) || isVideoFile(f));
  const afterFiles = walkFiles(afterDir).filter(f => isImageFile(f) || isVideoFile(f));
  const byStem = (files) => {
    const map = new Map();
    for (const f of files) {
      const name = basename(f).replace(/^(before|after)[-_]?/i, "");
      if (!map.has(name)) map.set(name, f);
    }
    return map;
  };
  const bMap = byStem(beforeFiles);
  const aMap = byStem(afterFiles);
  const scenes = [];
  for (const [key, aPath] of aMap.entries()) {
    const bPath = bMap.get(key);
    const label = key.replace(extname(key), "").replace(/[-_]+/g, " ");
    const platform = /phone|mobile/i.test(aPath) ? "Mobile Web (390×844)" : "Desktop Web (1280×800)";
    if (bPath && isImageFile(bPath) && isImageFile(aPath)) {
      scenes.push({ platform, caption: label, before: bPath, after: aPath });
    } else if (bPath && isVideoFile(bPath) && isVideoFile(aPath)) {
      scenes.push({ platform, caption: label, before: bPath, after: aPath });
    } else if (isVideoFile(aPath)) {
      scenes.push({ platform, caption: label, clip: aPath });
    } else if (isImageFile(aPath)) {
      scenes.push({ platform, caption: label, image: aPath });
    }
  }
  if (scenes.length === 0) {
    const fallbackAfter = afterFiles.find(isVideoFile) || afterFiles.find(isImageFile);
    const fallbackBefore = beforeFiles.find(isVideoFile) || beforeFiles.find(isImageFile);
    if (fallbackAfter && fallbackBefore && isImageFile(fallbackAfter) === isImageFile(fallbackBefore)) {
      scenes.push({ platform: "Web Preview", caption: "Before vs After", before: fallbackBefore, after: fallbackAfter });
    } else if (fallbackAfter) {
      scenes.push(isVideoFile(fallbackAfter)
        ? { platform: "Web Preview", caption: "Live Preview", clip: fallbackAfter }
        : { platform: "Web Preview", caption: "Live Preview", image: fallbackAfter });
    }
  }
  return {
    mode: scenes.some(s => s.before && s.after) ? "before-after" : "feature",
    title: opts.title || "Preview Verification",
    subtitle: opts.subtitle || "Automated before & after verification",
    previewUrl: opts["preview-url"] || "",
    scenes: scenes.slice(0, 6),
  };
}

function findCirroLauncher() {
  const envLauncher = process.env.CAPTURE_CIRRO_BIN || process.env.CIRRO_LAUNCHER;
  const scriptName = process.platform === "win32" ? "cirro.cmd" : "cirro.sh";
  const candidates = [];
  if (envLauncher && existsSync(envLauncher)) candidates.push(envLauncher);

  const codexHomes = [process.env.CODEX_HOME, join(homedir(), ".codex")].filter(Boolean);
  for (const home of codexHomes) {
    for (const root of [
      join(home, "plugins/cache/openai-curated-remote/capture"),
      join(home, "plugins/cache/openai-bundled/capture"),
      join(home, "plugins/cache/openai-curated/capture"),
    ]) {
      if (!existsSync(root)) continue;
      for (const ver of readdirSync(root).sort().reverse()) {
        const launcher = join(root, ver, "skills/cirro-setup/scripts", scriptName);
        if (existsSync(launcher)) candidates.push(launcher);
      }
    }
  }

  for (const shared of [
    join(homedir(), ".local/share/exact-boat/capture/skills/cirro-setup/scripts", scriptName),
    join("/opt/disposabl-devices/capture/skills/cirro-setup/scripts", scriptName),
  ]) {
    if (existsSync(shared)) candidates.push(shared);
  }

  for (const launcher of candidates) {
    const res = process.platform === "win32"
      ? spawnSync(launcher, ["--version"], { encoding: "utf8", timeout: 10_000 })
      : spawnSync("sh", [launcher, "--version"], { encoding: "utf8", timeout: 10_000 });
    if (res.status === 0 && (res.stdout || "").trim()) {
      return {
        available: true,
        launcher,
        version: (res.stdout || "").trim(),
        codexInstalled: Boolean(which("codex")),
      };
    }
  }
  return {
    available: false,
    launcher: null,
    version: null,
    codexInstalled: Boolean(which("codex")),
    installHint: "codex plugin add capture@openai-curated-remote",
  };
}

function ensureCirro({ autoInstall = false } = {}) {
  const current = findCirroLauncher();
  if (current.available) return current;
  if (!autoInstall || !current.codexInstalled) return current;
  const codex = which("codex");
  if (!codex) return current;
  const install = spawnSync(codex, ["plugin", "add", "capture@openai-curated-remote"], {
    encoding: "utf8",
    timeout: 90_000,
  });
  const after = findCirroLauncher();
  if (after.available) return { ...after, installedNow: true };
  return {
    ...after,
    installError: (install.stderr || install.stdout || "").trim().slice(-400) || undefined,
  };
}

function runCirro(launcher, args, options = {}) {
  const cmd = process.platform === "win32" ? launcher : "sh";
  const fullArgs = process.platform === "win32" ? args : [launcher, ...args];
  const res = spawnSync(cmd, fullArgs, { encoding: "utf8", timeout: 180_000, ...options });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim().slice(-1200);
    throw new Error(`cirro ${args[0] || ""} failed (exit ${res.status}): ${detail}`);
  }
  return (res.stdout || "").trim();
}

function inspectWithCirro(launcher, videoPath) {
  const raw = runCirro(launcher, ["inspect", resolve(videoPath), "--json"]);
  return JSON.parse(raw);
}

function buildCirroScreenplay({
  recordingPath,
  width,
  height,
  durationMs,
  platform,
  cirroEvents = [],
  highlights = [],
  beats = [],
  caption = "",
  accent = "#4a8fff",
  fps = 24,
  rawForCirro = true,
}) {
  const safeW = Math.max(2, Math.floor(width / 2) * 2);
  const safeH = Math.max(2, Math.floor(height / 2) * 2);
  const totalSrcMs = Math.max(1000, Math.floor(Number(durationMs) || 5000));
  const targetMaxMs = 26_000;
  const speed = totalSrcMs > targetMaxMs ? Number((totalSrcMs / targetMaxMs).toFixed(2)) : 1.0;
  const storyDurationMs = Math.max(800, Math.floor(totalSrcMs / speed));
  const mapStoryMs = (srcMs) => Math.max(0, Math.min(storyDurationMs, Math.round(srcMs / speed)));

  const resolvedPlatform = platform === "macos" || platform === "windows" || platform === "linux"
    ? platform
    : (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");

  const validAccent = /^#[0-9a-fA-F]{6}$/.test(accent || "") ? accent : "#4a8fff";
  const clampPt = (pt) => ({
    x: Math.max(0, Math.min(safeW - 1, Math.round(Number(pt?.x) || 0))),
    y: Math.max(0, Math.min(safeH - 1, Math.round(Number(pt?.y) || 0))),
  });

  // Normalize & strictly sort Cirro recording events within [0, totalSrcMs - 1]
  const normalizedEvents = [];
  if (rawForCirro && Array.isArray(cirroEvents)) {
    for (const ev of cirroEvents) {
      if (!ev || typeof ev.type !== "string") continue;
      const source_ms = Math.max(0, Math.min(totalSrcMs - 1, Math.round(Number(ev.source_ms) || 0)));
      if (ev.type === "move" && ev.position) {
        normalizedEvents.push({ type: "move", source_ms, position: clampPt(ev.position) });
      } else if ((ev.type === "click" || ev.type === "double_click") && ev.position) {
        normalizedEvents.push({
          type: ev.type,
          source_ms,
          position: clampPt(ev.position),
          button: ["left", "middle", "right", "back", "forward"].includes(ev.button) ? ev.button : "left",
        });
      } else if (ev.type === "scroll" && ev.position) {
        normalizedEvents.push({ type: "scroll", source_ms, position: clampPt(ev.position) });
      } else if (ev.type === "drag" && ev.from && ev.to) {
        normalizedEvents.push({
          type: "drag",
          source_ms,
          from: clampPt(ev.from),
          to: clampPt(ev.to),
          button: ["left", "middle", "right", "back", "forward"].includes(ev.button) ? ev.button : "left",
        });
      } else if (ev.type === "shortcut" && typeof ev.key === "string" && ev.key.length > 0) {
        normalizedEvents.push({
          type: "shortcut",
          source_ms,
          key: ev.key,
          modifiers: Array.isArray(ev.modifiers) ? ev.modifiers.map(String) : [],
        });
      } else if (ev.type === "typing" && ev.display && typeof ev.display.mode === "string") {
        normalizedEvents.push({ type: "typing", source_ms, display: ev.display });
      }
    }
    normalizedEvents.sort((a, b) => a.source_ms - b.source_ms);
  }

  // Clamp highlights strictly inside recording geometry and story duration
  const normalizedHighlights = [];
  for (const h of Array.isArray(highlights) ? highlights : []) {
    const r = h?.rect;
    if (!r) continue;
    const x = Math.max(0, Math.min(safeW - 2, Math.floor(Number(r.x) || 0)));
    const y = Math.max(0, Math.min(safeH - 2, Math.floor(Number(r.y) || 0)));
    const w = Math.max(0, Math.min(safeW - x, Math.ceil(Number(r.width) || 0)));
    const hPx = Math.max(0, Math.min(safeH - y, Math.ceil(Number(r.height) || 0)));
    if (w < 8 || hPx < 8) continue;
    const start_ms = mapStoryMs(Number(h.startMs ?? h.start_ms) || 0);
    const end_ms = Math.min(storyDurationMs, Math.max(start_ms + 300, mapStoryMs(Number(h.endMs ?? h.end_ms) || (start_ms + 1000))));
    if (end_ms > start_ms && end_ms <= storyDurationMs) {
      normalizedHighlights.push({ start_ms, end_ms, rect: { x, y, width: w, height: hPx } });
    }
  }

  // Build deliberate camera keyframes (full-frame -> subtle zoom on primary interaction -> full-frame)
  const fullCenter = { x: Math.round(safeW / 2), y: Math.round(safeH / 2) };
  const camera = [{ at_ms: 0, center: fullCenter, zoom: 1 }];
  const focusTarget = (() => {
    const clickEv = normalizedEvents.find(e => e.type === "click" || e.type === "double_click");
    if (clickEv) {
      return { storyMs: mapStoryMs(clickEv.source_ms), x: clickEv.position.x, y: clickEv.position.y };
    }
    if (normalizedHighlights.length > 0) {
      const h = normalizedHighlights[0];
      return {
        storyMs: h.start_ms,
        x: Math.round(h.rect.x + h.rect.width / 2),
        y: Math.round(h.rect.y + h.rect.height / 2),
      };
    }
    return null;
  })();

  let coverAtMs = Math.min(storyDurationMs - 1, Math.max(0, Math.round(storyDurationMs * 0.35)));
  if (focusTarget && storyDurationMs >= 2500) {
    const zoomInAt = Math.max(400, Math.min(storyDurationMs - 1400, focusTarget.storyMs - 150));
    const zoomOutAt = Math.min(storyDurationMs - 300, zoomInAt + Math.min(2400, Math.round(storyDurationMs * 0.42)));
    if (zoomOutAt > zoomInAt + 400) {
      camera.push({ at_ms: zoomInAt, center: { x: focusTarget.x, y: focusTarget.y }, zoom: 1.32 });
      camera.push({ at_ms: zoomOutAt, center: fullCenter, zoom: 1 });
      coverAtMs = Math.min(storyDurationMs - 1, Math.max(0, zoomInAt + 350));
    }
  }

  // Build non-overlapping ASD-STE100 captions within [0, storyDurationMs]
  const captions = [];
  const rawBeats = Array.isArray(beats) && beats.length > 0
    ? beats
    : (caption ? [{ startMs: 0, endMs: totalSrcMs, caption }] : []);
  let cursorMs = 0;
  for (const b of rawBeats) {
    const text = String(b?.caption || b?.text || "").trim().slice(0, 90);
    if (!text) continue;
    const s = Math.max(cursorMs, mapStoryMs(Number(b.startMs ?? b.start_ms) || cursorMs));
    const e = Math.min(storyDurationMs, Math.max(s + 600, mapStoryMs(Number(b.endMs ?? b.end_ms) || totalSrcMs)));
    if (s < storyDurationMs && e > s) {
      captions.push({ start_ms: s, end_ms: e, text });
      cursorMs = e;
    }
  }

  const recording = {
    path: resolve(recordingPath),
    platform: resolvedPlatform,
    dimensions: { width: safeW, height: safeH },
  };
  if (normalizedEvents.length > 0) recording.events = normalizedEvents;

  const edit = {
    clips: [{ start_ms: 0, end_ms: totalSrcMs, speed }],
    cover: { at_ms: coverAtMs },
    camera,
    style: {
      accent: validAccent,
      camera_response_ms: 520,
      cursor_size: 1.0,
    },
  };
  if (captions.length > 0) edit.captions = captions;
  if (normalizedHighlights.length > 0) edit.highlights = normalizedHighlights.slice(0, 8);

  return {
    version: 1,
    recording,
    edit,
    render: {
      width: safeW,
      height: safeH,
      fps: Math.max(12, Math.min(60, Number(fps) || 24)),
    },
  };
}

function renderWithCirro({ launcher, screenplay, outWebm, posterPng = null, screenplayPath = null }) {
  const workDir = screenplayPath ? dirname(resolve(screenplayPath)) : mkdtempSync(join(tmpdir(), "disposabl-cirro-"));
  const spPath = screenplayPath ? resolve(screenplayPath) : join(workDir, "screenplay.json");
  mkdirSync(dirname(spPath), { recursive: true });
  mkdirSync(dirname(resolve(outWebm)), { recursive: true });
  writeFileSync(spPath, JSON.stringify(screenplay, null, 2) + "\n", "utf8");
  try {
    const validation = JSON.parse(runCirro(launcher, ["validate", spPath, "--json"]));
    const renderOut = JSON.parse(runCirro(launcher, ["render", spPath, "-o", resolve(outWebm), "--json"]));
    if (posterPng) {
      const coverMs = Math.max(0, Number(screenplay?.edit?.cover?.at_ms) || 0);
      spawnSync(
        process.platform === "win32" ? launcher : "sh",
        process.platform === "win32"
          ? ["frame", spPath, "--at-ms", String(coverMs), "-o", resolve(posterPng)]
          : [launcher, "frame", spPath, "--at-ms", String(coverMs), "-o", resolve(posterPng)],
        { encoding: "utf8", timeout: 60_000 },
      );
    }
    return { validation, render: renderOut, screenplayPath: spPath };
  } finally {
    if (!screenplayPath) rmSync(workDir, { recursive: true, force: true });
  }
}

function resolveRepoSlug(explicitRepo) {
  if (explicitRepo) return explicitRepo;
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const remote = run("git", ["remote", "get-url", "origin"]);
  const m = remote.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/);
  if (!m) throw new Error(`Could not determine GitHub repository from origin (${remote}). Pass --repo owner/name.`);
  return m[1];
}

function videoMimeType(filePath) {
  const ext = extname(filePath || "").toLowerCase();
  if (ext === ".webm") return "video/webm";
  if (ext === ".mov") return "video/quicktime";
  return "video/mp4";
}

function uploadGitHubAttachment({ repo, filePath, name }) {
  const abs = resolve(filePath);
  if (!existsSync(abs)) throw new Error(`Missing video file: ${abs}`);
  const bytes = statSync(abs).size;
  if (bytes <= 0) throw new Error(`Empty video file: ${abs}`);
  const repoIdRes = spawnSync("gh", ["api", `repos/${repo}`, "--jq", ".id"], { encoding: "utf8" });
  if (repoIdRes.status !== 0) return null;
  const repoId = (repoIdRes.stdout || "").trim();
  if (!/^\d+$/.test(repoId)) return null;
  const fileName = name || basename(abs);
  const contentType = videoMimeType(abs);
  const res = spawnSync("gh", [
    "api", "https://uploads.github.com/user-attachments/assets",
    "--method", "POST",
    "--input", abs,
    "-f", `name=${fileName}`,
    "-f", `content_type=${contentType}`,
    "-F", `repository_id=${repoId}`,
    "-H", "Content-Type: application/octet-stream",
    "-H", `Content-Length: ${bytes}`,
    "-H", "Accept: application/vnd.github+json",
    "-H", "X-GitHub-Api-Version: 2022-11-28",
    "--jq", ".url",
  ], { encoding: "utf8", timeout: 120_000 });
  if (res.status !== 0) return null;
  const url = (res.stdout || "").trim();
  return /^https:\/\/github\.com\/user-attachments\/assets\//.test(url) ? url : null;
}

function buildNativeVideoBlock({ sha, videoUrl, beforeUrl, afterUrl, beforeCaption, afterCaption, caption, previewUrl, platforms, durationSec }) {
  const metaParts = [];
  if (Number.isFinite(durationSec) && durationSec > 0) metaParts.push(`${Math.round(durationSec)}s`);
  if (previewUrl) metaParts.push(`[Live preview](${previewUrl})`);
  if (platforms?.length) metaParts.push(platforms.join(" · "));

  const lines = [
    "<!-- disposabl:verification:start -->",
    `<!-- disposabl:verification:sha=${sha} -->`,
    "## Verification",
    "",
  ];
  if (beforeUrl && afterUrl) {
    lines.push("| Before | After |");
    lines.push("| --- | --- |");
    if (beforeCaption || afterCaption) {
      lines.push(`| ${beforeCaption || "Baseline"} | ${afterCaption || "Updated"} |`);
    }
    lines.push(`| [Watch before](${beforeUrl}) | [Watch after](${afterUrl}) |`);
  } else {
    if (caption) lines.push(caption, "");
    lines.push(videoUrl);
  }
  if (metaParts.length) {
    lines.push("", metaParts.join(" · "));
  }
  lines.push("<!-- disposabl:verification:end -->");
  return lines.join("\n");
}

function buildVerificationBlock({ repo, pr, sha, meta, previewUrl, mp4Url }) {
  const inlineUrl = `https://github.com/${repo}/blob/disposabl-proof/pr-${pr}/${sha}/${meta.inlineFile}?raw=true`;
  const resolvedMp4 = mp4Url || `https://github.com/${repo}/releases/download/disposabl-proof/pr-${pr}-${sha}-verify.mp4`;
  const durLabel = `${Math.round(meta.durationSec)}s`;
  const parts = [`▶ [Watch HD MP4 (${durLabel})](${resolvedMp4})`];
  if (previewUrl) parts.push(`[Live preview](${previewUrl})`);
  if (meta.platforms?.length) parts.push(meta.platforms.join(" · "));
  return [
    "<!-- disposabl:verification:start -->",
    `<!-- disposabl:verification:sha=${sha} -->`,
    "## Verification",
    "",
    `[![Verification video (${durLabel})](${inlineUrl})](${resolvedMp4})`,
    "",
    parts.join(" · "),
    "<!-- disposabl:verification:end -->",
  ].join("\n");
}

function mergePrBody(existingBody, block) {
  let body = String(existingBody || "").trimEnd();
  // Replace existing managed verification block if present.
  const managedRe = /<!-- disposabl:verification:start -->[\s\S]*?<!-- disposabl:verification:end -->/;
  if (managedRe.test(body)) {
    return body.replace(managedRe, block) + "\n";
  }
  // Strip legacy verbose "## Preview verification" or "## Proof" blocks before appending clean video proof.
  body = body
    .replace(/\n*## (?:Preview verification|Proof)\n[\s\S]*?(?=\n<!-- codesmith:footer -->|\n## |\s*$)/g, "")
    .trimEnd();
  const codesmithIdx = body.indexOf("<!-- codesmith:footer -->");
  if (codesmithIdx !== -1) {
    const before = body.slice(0, codesmithIdx).trimEnd();
    const after = body.slice(codesmithIdx);
    return `${before}\n\n${block}\n\n${after}\n`;
  }
  return body ? `${body}\n\n${block}\n` : `${block}\n`;
}

function pushProofBranch({ repo, pr, sha, dir, meta }) {
  const stage = mkdtempSync(join(tmpdir(), "disposabl-proof-git-"));
  try {
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
    const remoteUrl = `https://github.com/${repo}.git`;
    // Pass GitHub Actions credentials via GIT_CONFIG_* env vars so tokens never appear in URLs, .git/config, or error text.
    const gitAuthEnv = (process.env.GITHUB_ACTIONS === "true" && token)
      ? {
          ...process.env,
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
        }
      : process.env;
    run("git", ["init", "-q"], { cwd: stage });
    run("git", ["config", "user.name", "Disposabl Verification"], { cwd: stage });
    run("git", ["config", "user.email", "disposabl-agent@users.noreply.github.com"], { cwd: stage });
    run("git", ["remote", "add", "origin", remoteUrl], { cwd: stage });

    for (let attempt = 0; attempt < 2; attempt++) {
      const fetchRes = spawnSync("git", ["fetch", "--depth=1", "origin", "refs/heads/disposabl-proof"], { cwd: stage, env: gitAuthEnv, encoding: "utf8" });
      if (fetchRes.status === 0) {
        run("git", ["checkout", "-B", "disposabl-proof", "FETCH_HEAD"], { cwd: stage });
      } else {
        run("git", ["checkout", "--orphan", "disposabl-proof"], { cwd: stage });
        spawnSync("git", ["rm", "-rf", "--quiet", "."], { cwd: stage });
      }
      const targetDir = join(stage, `pr-${pr}`, sha);
      mkdirSync(targetDir, { recursive: true });
      copyFileSync(join(dir, meta.inlineFile), join(targetDir, meta.inlineFile));
      copyFileSync(join(dir, meta.mp4File), join(targetDir, meta.mp4File));
      if (meta.posterFile && existsSync(join(dir, meta.posterFile))) {
        copyFileSync(join(dir, meta.posterFile), join(targetDir, meta.posterFile));
      }
      run("git", ["add", `pr-${pr}/${sha}`], { cwd: stage });
      const status = run("git", ["status", "--porcelain"], { cwd: stage });
      if (!status) return;
      run("git", ["commit", "-m", `proof: PR #${pr} (${sha})`], { cwd: stage });
      const pushRes = spawnSync("git", ["push", "origin", "HEAD:refs/heads/disposabl-proof"], { cwd: stage, env: gitAuthEnv, encoding: "utf8" });
      if (pushRes.status === 0) return;
      if (attempt === 1) {
        throw new Error(`Failed to push disposabl-proof branch: ${(pushRes.stderr || pushRes.stdout || "").trim()}`);
      }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function uploadReleaseMp4({ repo, pr, sha, dir, meta }) {
  const tag = "disposabl-proof";
  const assetName = `pr-${pr}-${sha}-verify.mp4`;
  const staged = join(dir, assetName);
  copyFileSync(join(dir, meta.mp4File), staged);
  const view = spawnSync("gh", ["release", "view", tag, "-R", repo], { encoding: "utf8" });
  if (view.status === 0) {
    run("gh", ["release", "upload", tag, staged, "--clobber", "-R", repo]);
  } else {
    run("gh", [
      "release", "create", tag, staged,
      "--prerelease",
      "--target", "disposabl-proof",
      "--title", "Disposabl Verification Videos",
      "--notes", "Automated PR verification videos attached by Disposabl.",
      "-R", repo,
    ]);
  }
}

function ensureBranchFallbackAssets(videoPath, workDir) {
  const ffmpeg = ensureFfmpeg();
  const outMp4 = join(workDir, "verify.mp4");
  if (extname(videoPath).toLowerCase() === ".mp4") {
    copyFileSync(videoPath, outMp4);
  } else {
    run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", videoPath,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an",
      outMp4,
    ]);
  }
  const inline = exportInlineAnimation(ffmpeg, outMp4, workDir, workDir);
  const dur = probeDuration(outMp4) || 8;
  return {
    durationSec: Number(dur.toFixed(1)),
    mp4File: "verify.mp4",
    inlineFile: inline.file,
    posterFile: null,
    platforms: [],
  };
}

function publish({
  pr,
  dir,
  videoPath,
  beforeVideoPath,
  afterVideoPath,
  beforeCaption,
  afterCaption,
  caption,
  previewUrl,
  repoArg,
  shaArg,
  onlyIfMissing,
  dryRun,
  noNativeUpload,
}) {
  const repo = resolveRepoSlug(repoArg);
  const prData = dryRun ? { body: "", headRefOid: shaArg || "0000000" }
    : JSON.parse(run("gh", ["pr", "view", String(pr), "-R", repo, "--json", "body,headRefOid"]));
  const sha = (shaArg || prData.headRefOid || run("git", ["rev-parse", "HEAD"])).slice(0, 7);

  if (onlyIfMissing && (prData.body || "").includes(`<!-- disposabl:verification:sha=${sha} -->`)) {
    console.log(JSON.stringify({ skipped: true, reason: "already_published_for_sha", pr, sha }));
    return;
  }

  let meta = null;
  let primaryVideo = videoPath ? resolve(videoPath) : null;
  let resolvedBeforeVideo = beforeVideoPath ? resolve(beforeVideoPath) : null;
  let resolvedAfterVideo = afterVideoPath ? resolve(afterVideoPath) : null;
  if (dir) {
    const metaPath = join(dir, "verify.json");
    if (!existsSync(metaPath)) throw new Error(`Missing ${metaPath}. Run compose, cirro-render, or walkthrough first.`);
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
    if (!resolvedBeforeVideo && !resolvedAfterVideo && meta.beforeVideoFile && meta.afterVideoFile) {
      resolvedBeforeVideo = join(dir, meta.beforeVideoFile);
      resolvedAfterVideo = join(dir, meta.afterVideoFile);
    }
    const candidate = meta.videoFile || meta.mp4File;
    if (!primaryVideo && candidate) primaryVideo = join(dir, candidate);
  }
  const effectivePreview = previewUrl || meta?.previewUrl || "";
  const effectivePlatforms = meta?.platforms || [];

  // Mode A: Side-by-side Before / After native video attachments
  if (resolvedBeforeVideo && resolvedAfterVideo) {
    const bAbs = resolvedBeforeVideo;
    const aAbs = resolvedAfterVideo;
    if (dryRun) {
      const block = buildNativeVideoBlock({
        sha,
        beforeUrl: `https://github.com/user-attachments/assets/dry-run-before`,
        afterUrl: `https://github.com/user-attachments/assets/dry-run-after`,
        beforeCaption,
        afterCaption,
        previewUrl: effectivePreview,
        platforms: effectivePlatforms,
      });
      console.log(mergePrBody(prData.body, block));
      return;
    }
    const bUrl = noNativeUpload ? null : uploadGitHubAttachment({ repo, filePath: bAbs, name: `pr-${pr}-${sha}-before${extname(bAbs) || ".mp4"}` });
    const aUrl = noNativeUpload ? null : uploadGitHubAttachment({ repo, filePath: aAbs, name: `pr-${pr}-${sha}-after${extname(aAbs) || ".mp4"}` });
    if (bUrl && aUrl) {
      const block = buildNativeVideoBlock({
        sha,
        beforeUrl: bUrl,
        afterUrl: aUrl,
        beforeCaption,
        afterCaption,
        previewUrl: effectivePreview,
        platforms: effectivePlatforms,
      });
      const updatedBody = mergePrBody(prData.body, block);
      const bodyFile = join(tmpdir(), `disposabl-pr-${pr}-${sha}-body.md`);
      writeFileSync(bodyFile, updatedBody, "utf8");
      run("gh", ["pr", "edit", String(pr), "-R", repo, "--body-file", bodyFile]);
      rmSync(bodyFile, { force: true });
      console.log(JSON.stringify({ published: true, transport: "github-attachment-pair", repo, pr: Number(pr), sha, beforeUrl: bUrl, afterUrl: aUrl }, null, 2));
      return;
    }
    // Fall back to composing a side-by-side clip if native upload is unavailable (e.g. GITHUB_TOKEN in CI)
    const fallbackDir = mkdtempSync(join(tmpdir(), "disposabl-proof-pair-"));
    try {
      const composed = compose({
        mode: "before-after",
        title: caption || "Before vs After",
        subtitle: effectivePreview || "Verification",
        previewUrl: effectivePreview,
        scenes: [{ platform: "Before vs After", caption: afterCaption || caption || "", before: bAbs, after: aAbs }],
      }, fallbackDir);
      publish({ pr, dir: fallbackDir, previewUrl: effectivePreview, repoArg: repo, shaArg: sha, onlyIfMissing: false, dryRun: false, noNativeUpload: true });
      return;
    } finally {
      rmSync(fallbackDir, { recursive: true, force: true });
    }
  }

  if (!primaryVideo || !existsSync(primaryVideo)) {
    throw new Error("Provide --dir <out-dir>, --video <file>, or --before-video + --after-video.");
  }

  if (dryRun) {
    const block = buildNativeVideoBlock({
      sha,
      videoUrl: "https://github.com/user-attachments/assets/dry-run-video",
      caption,
      previewUrl: effectivePreview,
      platforms: effectivePlatforms,
      durationSec: meta?.durationSec ?? probeDuration(primaryVideo) ?? 0,
    });
    console.log(mergePrBody(prData.body, block));
    return;
  }

  // Prefer native GitHub PR video attachment (renders real HTML5 <video> player directly in the PR!)
  const attachedUrl = noNativeUpload ? null : uploadGitHubAttachment({
    repo,
    filePath: primaryVideo,
    name: `pr-${pr}-${sha}-verify${extname(primaryVideo) || ".mp4"}`,
  });
  if (attachedUrl) {
    const durationSec = meta?.durationSec ?? Number((probeDuration(primaryVideo) || 0).toFixed(1));
    const block = buildNativeVideoBlock({
      sha,
      videoUrl: attachedUrl,
      caption,
      previewUrl: effectivePreview,
      platforms: effectivePlatforms,
      durationSec,
    });
    const updatedBody = mergePrBody(prData.body, block);
    const bodyFile = join(tmpdir(), `disposabl-pr-${pr}-${sha}-body.md`);
    writeFileSync(bodyFile, updatedBody, "utf8");
    run("gh", ["pr", "edit", String(pr), "-R", repo, "--body-file", bodyFile]);
    rmSync(bodyFile, { force: true });
    console.log(JSON.stringify({
      published: true,
      transport: "github-attachment",
      repo,
      pr: Number(pr),
      sha,
      durationSec,
      videoUrl: attachedUrl,
    }, null, 2));
    return;
  }

  // Fallback for CI tokens without user-attachments scope: push inline WebP/GIF to disposabl-proof branch + HD MP4 release
  let workDir = dir;
  let cleanupWork = false;
  if (!meta || !meta.mp4File || !meta.inlineFile || !existsSync(join(workDir, meta.inlineFile))) {
    workDir = mkdtempSync(join(tmpdir(), "disposabl-proof-fb-"));
    cleanupWork = true;
    meta = ensureBranchFallbackAssets(primaryVideo, workDir);
  }
  try {
    pushProofBranch({ repo, pr, sha, dir: workDir, meta });
    let mp4Url = `https://github.com/${repo}/releases/download/disposabl-proof/pr-${pr}-${sha}-verify.mp4`;
    try {
      uploadReleaseMp4({ repo, pr, sha, dir: workDir, meta });
    } catch (err) {
      console.error("Release upload failed, falling back to disposabl-proof branch raw MP4:", err instanceof Error ? err.message : String(err));
      mp4Url = `https://github.com/${repo}/blob/disposabl-proof/pr-${pr}/${sha}/${meta.mp4File}?raw=true`;
    }
    const block = buildVerificationBlock({
      repo,
      pr,
      sha,
      meta,
      previewUrl: effectivePreview,
      mp4Url,
    });
    const updatedBody = mergePrBody(prData.body, block);
    const bodyFile = join(workDir, "pr-body.md");
    writeFileSync(bodyFile, updatedBody, "utf8");
    run("gh", ["pr", "edit", String(pr), "-R", repo, "--body-file", bodyFile]);
    console.log(JSON.stringify({
      published: true,
      transport: "disposabl-proof-branch",
      repo,
      pr: Number(pr),
      sha,
      durationSec: meta.durationSec,
      inlineUrl: `https://github.com/${repo}/blob/disposabl-proof/pr-${pr}/${sha}/${meta.inlineFile}?raw=true`,
      mp4Url,
    }, null, 2));
  } finally {
    if (cleanupWork) rmSync(workDir, { recursive: true, force: true });
  }
}

function runCirroRenderCmd(opts, flags) {
  const outDir = resolve(opts["out-dir"] || opts.out || "");
  if ((!opts.recording && !opts.screenplay) || (!opts["out-dir"] && !opts.out)) {
    throw new Error("Usage: proof-video.mjs cirro-render --recording <video> [--events <events.json>] [--screenplay <screenplay.json>] --out-dir <dir> [--caption <text>] [--accent <#hex>] [--fps 24]");
  }
  const cirro = ensureCirro({ autoInstall: !flags.has("no-install") });
  if (!cirro.available) {
    throw new Error(`Cirro is not installed. Run \`${cirro.installHint}\` or \`proof-video.mjs cirro-install\`.`);
  }
  mkdirSync(outDir, { recursive: true });
  let screenplay;
  if (opts.screenplay) {
    screenplay = JSON.parse(readFileSync(resolve(opts.screenplay), "utf8"));
  } else {
    const recPath = resolve(opts.recording);
    const info = inspectWithCirro(cirro.launcher, recPath);
    const journal = opts.events ? JSON.parse(readFileSync(resolve(opts.events), "utf8")) : {};
    screenplay = buildCirroScreenplay({
      recordingPath: recPath,
      width: info.width || journal.width || 1280,
      height: info.height || journal.height || 800,
      durationMs: info.duration_ms || journal.durationMs || 5000,
      platform: journal.platform,
      cirroEvents: journal.cirroEvents || [],
      highlights: journal.highlights || [],
      beats: journal.beats || [],
      caption: opts.caption || opts.title || "",
      accent: opts.accent || "#4a8fff",
      fps: Number(opts.fps) || 24,
      rawForCirro: journal.rawForCirro !== false && !flags.has("no-events"),
    });
  }
  const outWebm = join(outDir, "verify.webm");
  const posterPng = join(outDir, "verify.poster.png");
  const screenplayPath = join(outDir, "screenplay.json");
  const rendered = renderWithCirro({
    launcher: cirro.launcher,
    screenplay,
    outWebm,
    posterPng,
    screenplayPath,
  });
  const outInfo = inspectWithCirro(cirro.launcher, outWebm);
  const result = {
    renderer: "cirro",
    cirroVersion: cirro.version,
    mode: opts.mode || "feature",
    title: opts.title || "Verification Demo",
    subtitle: opts.subtitle || "",
    previewUrl: opts["preview-url"] || "",
    durationSec: Number(((outInfo.duration_ms || 0) / 1000).toFixed(1)),
    width: outInfo.width,
    height: outInfo.height,
    platforms: opts.platform ? [opts.platform] : ["Web"],
    videoFile: "verify.webm",
    videoBytes: statSync(outWebm).size,
    posterFile: existsSync(posterPng) ? "verify.poster.png" : null,
    screenplayFile: "screenplay.json",
    validation: rendered.validation,
  };
  writeFileSync(join(outDir, "verify.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(result, null, 2));
  return result;
}

function runCodexCaptureCmd(opts, flags) {
  const url = opts.url;
  const outDir = resolve(opts["out-dir"] || opts.out || "");
  if (!url || (!opts["out-dir"] && !opts.out)) {
    throw new Error("Usage: proof-video.mjs codex-capture --url <url> --out-dir <dir> [--before-url <url>] [--pr <num>] [--task <text>] [--repo <owner/repo>] [--publish]");
  }
  const codex = which("codex");
  if (!codex) {
    throw new Error("codex CLI was not found in PATH. Use `proof-video.mjs walkthrough` (direct Cirro) or install Codex CLI.");
  }
  const cirro = ensureCirro({ autoInstall: true });
  mkdirSync(outDir, { recursive: true });
  const scriptPath = resolve(fileURLToPath(import.meta.url));
  const recorderPath = join(dirname(scriptPath), "capture-walkthrough.mjs");
  const targetVideo = join(outDir, "verify.webm");
  const beforeNote = opts["before-url"]
    ? `Also record the baseline URL ${opts["before-url"]} as ${join(outDir, "before.webm")} and the updated URL ${url} as ${join(outDir, "after.webm")}.`
    : `Render the final edited VP9 WebM video to ${targetVideo} (5–30 seconds).`;
  const prompt = [
    "You are a focused post-PR verification video subagent using OpenAI Capture (Cirro).",
    cirro.available ? `Cirro launcher is installed at: ${cirro.launcher} (${cirro.version}).` : "Install Capture if needed via `codex plugin add capture@openai-curated-remote`.",
    `Target preview URL: ${url}`,
    opts.task ? `Verification focus: ${opts.task}` : "Record a crisp, real interactive walkthrough of the live preview showing the main user flow and visual polish.",
    beforeNote,
    `You can record cursor-free raw footage + Cirro event journals with: bun ${recorderPath} --url "${url}" --out-dir "${join(outDir, "raw")}" --raw-for-cirro`,
    `Then craft/validate a Cirro screenplay (smooth animated cursor, click ripples, subtle zoom on key interaction, short ASD-STE100 captions, and a crisp cover frame) and render with: sh "${cirro.launcher || "<cirro.sh>"}" validate/render ...`,
    `Inspect at least one rendered frame with \`cirro.sh frame\` to verify readability before finishing.`,
    `Write ${join(outDir, "verify.json")} with { "renderer": "cirro", "videoFile": "verify.webm", "previewUrl": "${opts["preview-url"] || url}", "platforms": ["Web"] }.`,
  ].join("\n");

  const res = spawnSync(codex, [
    "exec",
    "--full-auto",
    "--skip-git-repo-check",
    prompt,
  ], {
    encoding: "utf8",
    stdio: "inherit",
    timeout: 600_000,
  });
  if (res.status !== 0) {
    throw new Error(`codex-capture subagent exited with status ${res.status}`);
  }
  const beforeWebm = join(outDir, "before.webm");
  const afterWebm = join(outDir, "after.webm");
  if (!existsSync(targetVideo) && !(existsSync(beforeWebm) && existsSync(afterWebm))) {
    throw new Error(`codex-capture finished without producing ${targetVideo} (or before.webm + after.webm).`);
  }
  if (!existsSync(join(outDir, "verify.json"))) {
    const dur = probeDuration(existsSync(targetVideo) ? targetVideo : afterWebm) || 0;
    const meta = existsSync(beforeWebm) && existsSync(afterWebm)
      ? { renderer: "cirro", mode: "before-after", previewUrl: opts["preview-url"] || url, platforms: ["Web"], beforeVideoFile: "before.webm", afterVideoFile: "after.webm", durationSec: Number(dur.toFixed(1)) }
      : { renderer: "cirro", mode: "feature", previewUrl: opts["preview-url"] || url, platforms: ["Web"], videoFile: "verify.webm", durationSec: Number(dur.toFixed(1)) };
    writeFileSync(join(outDir, "verify.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");
  }
  if (flags.has("publish") && opts.pr) {
    publish({
      pr: opts.pr,
      dir: outDir,
      previewUrl: opts["preview-url"] || url,
      repoArg: opts.repo || "",
      shaArg: opts.sha || "",
      caption: opts.caption || opts.task || "",
      beforeCaption: opts["before-caption"] || "Before",
      afterCaption: opts["after-caption"] || "After",
      onlyIfMissing: flags.has("only-if-missing"),
      dryRun: flags.has("dry-run"),
      noNativeUpload: flags.has("no-native-upload"),
    });
  }
}

async function runWalkthrough(opts, flags) {
  const url = opts.url;
  const outDir = resolve(opts["out-dir"] || opts.out || "");
  if (!url || (!opts["out-dir"] && !opts.out)) {
    throw new Error("Usage: proof-video.mjs walkthrough --url <url> [--before-url <url>] --out-dir <dir> [--title <t>] [--subtitle <s>] [--actions <json>] [--viewport WxH] [--desktop-only] [--no-cirro]");
  }
  mkdirSync(outDir, { recursive: true });
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const recorderMod = await import(join(scriptDir, "capture-walkthrough.mjs"));
  const actions = opts.actions ? JSON.parse(readFileSync(resolve(opts.actions), "utf8")) : null;
  const beforeUrl = opts["before-url"] || "";
  const [vpW, vpH] = (opts.viewport || "1280x800").split("x").map(Number);
  const width = vpW > 0 ? vpW : 1280;
  const height = vpH > 0 ? vpH : 800;

  // Prefer OpenAI Capture (Cirro) directly whenever available on this machine (local Mac/Linux or Boat sandbox).
  const cirro = flags.has("no-cirro") ? { available: false } : ensureCirro({ autoInstall: !flags.has("no-install") });
  const rawDir = mkdtempSync(join(tmpdir(), "disposabl-wt-"));
  try {
    if (cirro.available) {
      const renderOneCirro = async (targetUrl, label, outName, captionText) => {
        const journal = await recorderMod.recordWalkthrough({
          url: targetUrl,
          outDir: join(rawDir, label),
          width,
          height,
          actions,
          rawForCirro: true,
          colorScheme: opts["color-scheme"] || null,
        });
        const info = inspectWithCirro(cirro.launcher, journal.mp4Path);
        const screenplay = buildCirroScreenplay({
          recordingPath: journal.mp4Path,
          width: info.width || width,
          height: info.height || height,
          durationMs: info.duration_ms || journal.durationMs,
          platform: journal.platform,
          cirroEvents: journal.cirroEvents,
          highlights: journal.highlights,
          beats: journal.beats,
          caption: captionText || opts.title || "",
          accent: opts.accent || "#4a8fff",
          fps: Number(opts.fps) || 24,
          rawForCirro: true,
        });
        const outWebm = join(outDir, outName);
        const posterPng = join(outDir, outName.replace(/\.webm$/i, ".poster.png"));
        const spPath = join(outDir, outName.replace(/\.webm$/i, ".screenplay.json"));
        renderWithCirro({
          launcher: cirro.launcher,
          screenplay,
          outWebm,
          posterPng,
          screenplayPath: spPath,
        });
        const outInfo = inspectWithCirro(cirro.launcher, outWebm);
        return {
          file: outName,
          bytes: statSync(outWebm).size,
          posterFile: existsSync(posterPng) ? basename(posterPng) : null,
          screenplayFile: basename(spPath),
          durationSec: Number(((outInfo.duration_ms || 0) / 1000).toFixed(1)),
          width: outInfo.width,
          height: outInfo.height,
        };
      };

      const platformLabel = width <= 480 ? `Mobile Web (${width}×${height})` : `Desktop Web (${width}×${height})`;
      if (beforeUrl) {
        const beforeOut = await renderOneCirro(beforeUrl, "before", "before.webm", opts["before-caption"] || "Baseline behavior");
        const afterOut = await renderOneCirro(url, "after", "after.webm", opts["after-caption"] || opts.title || "Updated behavior");
        const result = {
          renderer: "cirro",
          cirroVersion: cirro.version,
          mode: "before-after",
          title: opts.title || "Preview Walkthrough",
          subtitle: opts.subtitle || "Before vs After · Live Preview",
          previewUrl: opts["preview-url"] || url,
          durationSec: Math.max(beforeOut.durationSec, afterOut.durationSec),
          width: afterOut.width,
          height: afterOut.height,
          platforms: [platformLabel],
          beforeVideoFile: beforeOut.file,
          afterVideoFile: afterOut.file,
          videoFile: afterOut.file,
          posterFile: afterOut.posterFile,
        };
        writeFileSync(join(outDir, "verify.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
        console.log(JSON.stringify(result, null, 2));
        return result;
      }

      const mainOut = await renderOneCirro(url, "after", "verify.webm", opts["desktop-caption"] || opts.title || "");
      const result = {
        renderer: "cirro",
        cirroVersion: cirro.version,
        mode: "feature",
        title: opts.title || "Preview Walkthrough",
        subtitle: opts.subtitle || "Live Interactive Preview",
        previewUrl: opts["preview-url"] || url,
        durationSec: mainOut.durationSec,
        width: mainOut.width,
        height: mainOut.height,
        platforms: [platformLabel],
        videoFile: mainOut.file,
        videoBytes: mainOut.bytes,
        posterFile: mainOut.posterFile,
        screenplayFile: mainOut.screenplayFile,
      };
      writeFileSync(join(outDir, "verify.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
      console.log(JSON.stringify(result, null, 2));
      return result;
    }

    // Open fallback when Cirro is unavailable (e.g. headless CI runners without Codex Capture)
    const scenes = [];
    const desktopAfter = await recorderMod.recordWalkthrough({
      url,
      outDir: join(rawDir, "desktop-after"),
      width,
      height,
      actions,
      colorScheme: opts["color-scheme"] || null,
    });
    if (beforeUrl) {
      const desktopBefore = await recorderMod.recordWalkthrough({
        url: beforeUrl,
        outDir: join(rawDir, "desktop-before"),
        width,
        height,
        actions,
        colorScheme: opts["color-scheme"] || null,
      });
      scenes.push({
        platform: `Desktop Web (${width}×${height})`,
        caption: opts["desktop-caption"] || "Before vs After · Desktop walkthrough",
        before: desktopBefore.mp4Path,
        after: desktopAfter.mp4Path,
      });
    } else {
      scenes.push({
        platform: `Desktop Web (${width}×${height})`,
        caption: opts["desktop-caption"] || "Interactive desktop preview walkthrough",
        clip: desktopAfter.mp4Path,
      });
    }

    if (!flags.has("desktop-only") && width > 480) {
      const mobileAfter = await recorderMod.recordWalkthrough({
        url,
        outDir: join(rawDir, "mobile-after"),
        width: 390,
        height: 844,
        actions,
        colorScheme: opts["color-scheme"] || null,
      });
      if (beforeUrl) {
        const mobileBefore = await recorderMod.recordWalkthrough({
          url: beforeUrl,
          outDir: join(rawDir, "mobile-before"),
          width: 390,
          height: 844,
          actions,
          colorScheme: opts["color-scheme"] || null,
        });
        scenes.push({
          platform: "Mobile Web (390×844)",
          caption: opts["mobile-caption"] || "Before vs After · Mobile walkthrough",
          before: mobileBefore.mp4Path,
          after: mobileAfter.mp4Path,
        });
      } else {
        scenes.push({
          platform: "Mobile Web (390×844)",
          caption: opts["mobile-caption"] || "Interactive mobile preview walkthrough",
          clip: mobileAfter.mp4Path,
        });
      }
    }

    const composed = compose({
      mode: beforeUrl ? "before-after" : "feature",
      title: opts.title || "Preview Walkthrough",
      subtitle: opts.subtitle || (beforeUrl ? "Before vs After · Live Preview" : "Live Interactive Preview"),
      previewUrl: opts["preview-url"] || url,
      scenes,
    }, outDir);
    console.log(JSON.stringify(composed, null, 2));
    return composed;
  } finally {
    rmSync(rawDir, { recursive: true, force: true });
  }
}

async function main() {
  const { cmd, opts, flags } = parseArgs(process.argv.slice(2));
  if (cmd === "cirro-status") {
    console.log(JSON.stringify(findCirroLauncher(), null, 2));
    return;
  }
  if (cmd === "cirro-install") {
    const status = ensureCirro({ autoInstall: true });
    console.log(JSON.stringify(status, null, 2));
    if (!status.available) process.exit(1);
    return;
  }
  if (cmd === "cirro-render") {
    runCirroRenderCmd(opts, flags);
    return;
  }
  if (cmd === "codex-capture") {
    runCodexCaptureCmd(opts, flags);
    return;
  }
  if (cmd === "walkthrough") {
    await runWalkthrough(opts, flags);
    return;
  }
  if (cmd === "compose") {
    const manifestPath = opts.manifest;
    const outDir = opts["out-dir"] || opts.out;
    if (!manifestPath || !outDir) {
      throw new Error("Usage: proof-video.mjs compose --manifest <file.json> --out-dir <dir>");
    }
    const manifest = JSON.parse(readFileSync(resolve(manifestPath), "utf8"));
    const result = compose(manifest, resolve(outDir));
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === "from-e2e") {
    const beforeDir = opts["before-dir"];
    const afterDir = opts["after-dir"];
    const outDir = opts["out-dir"] || opts.out;
    if (!beforeDir || !afterDir || !outDir) {
      throw new Error("Usage: proof-video.mjs from-e2e --before-dir <dir> --after-dir <dir> --out-dir <dir>");
    }
    const manifest = buildManifestFromE2e(resolve(beforeDir), resolve(afterDir), opts);
    const result = compose(manifest, resolve(outDir));
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === "publish") {
    const pr = opts.pr;
    const dir = opts.dir || opts["out-dir"];
    if (!pr || (!dir && !opts.video && !(opts["before-video"] && opts["after-video"]))) {
      throw new Error("Usage: proof-video.mjs publish --pr <number> (--dir <out-dir> | --video <file> | --before-video <file> --after-video <file>) [--preview-url <url>]");
    }
    publish({
      pr,
      dir: dir ? resolve(dir) : null,
      videoPath: opts.video || null,
      beforeVideoPath: opts["before-video"] || null,
      afterVideoPath: opts["after-video"] || null,
      beforeCaption: opts["before-caption"] || "",
      afterCaption: opts["after-caption"] || "",
      caption: opts.caption || "",
      previewUrl: opts["preview-url"] || "",
      repoArg: opts.repo || "",
      shaArg: opts.sha || "",
      onlyIfMissing: flags.has("only-if-missing"),
      dryRun: flags.has("dry-run"),
      noNativeUpload: flags.has("no-native-upload"),
    });
    return;
  }
  console.error("Usage: proof-video.mjs <cirro-status|cirro-install|cirro-render|codex-capture|walkthrough|compose|from-e2e|publish> [options]");
  process.exit(1);
}

const isMain = import.meta.url === `file://${resolve(process.argv[1] || "")}`;
if (isMain) {
  try {
    await main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

export { buildCirroScreenplay, buildNativeVideoBlock, buildVerificationBlock, compose, ensureCirro, findCirroLauncher, mergePrBody };
