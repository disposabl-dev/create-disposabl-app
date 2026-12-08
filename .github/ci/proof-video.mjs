#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WIDTH = 1280, HEIGHT = 720, FPS = 24, MAX_INLINE_BYTES = 8 * 1024 * 1024;

function parseArgs(argv) {
  const [cmd, ...rest] = argv, opts = {}, flags = new Set();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2), next = rest[i + 1];
    if (!next || next.startsWith("--")) flags.add(key);
    else { opts[key] = next; i++; }
  }
  return { cmd, opts, flags };
}

function run(bin, args, options = {}) {
  const res = spawnSync(bin, args, { encoding: "utf8", ...options });
  if (res.status !== 0) throw new Error(`${bin} ${args.slice(0, 4).join(" ")} failed (${res.status}): ${(res.stderr || res.stdout || "").trim().slice(-800)}`);
  return (res.stdout || "").trim();
}

function which(bin) {
  const res = spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" });
  const first = res.status === 0 ? (res.stdout || "").trim().split(/\r?\n/)[0] : "";
  return first && existsSync(first) ? first : null;
}

function ensureFfmpeg() {
  let bin = which("ffmpeg");
  if (bin) return bin;
  if (process.platform === "linux" && spawnSync("sudo", ["-n", "apt-get", "update", "-qq"], { stdio: "ignore" }).status === 0) {
    spawnSync("sudo", ["-n", "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "-qq", "--no-install-recommends", "ffmpeg"], { stdio: "ignore" });
    bin = which("ffmpeg");
  }
  if (!bin) throw new Error("ffmpeg is required.");
  return bin;
}

const isVideo = (p) => /\.(mp4|webm|mov|m4v|mkv)$/i.test(p || "");
const isImage = (p) => /\.(png|jpe?g|webp)$/i.test(p || "");
const videoMime = (p) => ({ ".webm": "video/webm", ".mov": "video/quicktime" }[extname(p || "").toLowerCase()] || "video/mp4");

function probeDuration(file) {
  const ffprobe = which("ffprobe");
  if (!ffprobe || !existsSync(file)) return 0;
  const r = spawnSync(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { encoding: "utf8" });
  const n = Number((r.stdout || "").trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function encodeMedia(ffmpeg, input, durationSec, outMp4, splitInput = null) {
  const base = ["-y", "-hide_banner", "-loglevel", "error"];
  const enc = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-r", String(FPS), "-movflags", "+faststart", "-an", outMp4];
  if (splitInput) {
    const half = WIDTH / 2 - 12;
    const args = [...base];
    if (isImage(input)) args.push("-loop", "1", "-t", String(durationSec));
    args.push("-i", input);
    if (isImage(splitInput)) args.push("-loop", "1", "-t", String(durationSec));
    args.push("-i", splitInput);
    const vf = `[0:v]scale=${half}:${HEIGHT - 24}:force_original_aspect_ratio=decrease,pad=${half}:${HEIGHT - 24}:(ow-iw)/2:(oh-ih)/2:#050506[l];` +
      `[1:v]scale=${half}:${HEIGHT - 24}:force_original_aspect_ratio=decrease,pad=${half}:${HEIGHT - 24}:(ow-iw)/2:(oh-ih)/2:#050506[r];` +
      `[l][r]hstack=inputs=2,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:#000000,fps=${FPS}[v]`;
    run(ffmpeg, [...args, "-filter_complex", vf, "-map", "[v]", "-t", String(durationSec), ...enc]);
    return;
  }
  const args = [...base, ...(isImage(input) ? ["-loop", "1", "-t", String(durationSec)] : []), "-i", input];
  const vf = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:#050506,fps=${FPS}`;
  run(ffmpeg, [...args, "-vf", vf, ...(isVideo(input) && durationSec > 0 ? ["-t", String(durationSec)] : []), ...enc]);
}

function exportInline(ffmpeg, mp4Path, outDir, workDir) {
  const hasWebp = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout?.includes("libwebp");
  for (const [w, fps, q] of [[960, 12, 68], [800, 10, 58], [640, 8, 50]]) {
    if (hasWebp) {
      const out = join(outDir, "verify.webp");
      run(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-i", mp4Path, "-vf", `fps=${fps},scale=${w}:-2:flags=lanczos`, "-c:v", "libwebp", "-loop", "0", "-quality", String(q), "-compression_level", "4", out]);
      if (statSync(out).size <= MAX_INLINE_BYTES) return { file: "verify.webp", bytes: statSync(out).size };
    }
    const palette = join(workDir, `pal-${w}.png`), out = join(outDir, "verify.gif");
    run(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-i", mp4Path, "-vf", `fps=${fps},scale=${w}:-2:flags=lanczos,palettegen=max_colors=128`, palette]);
    run(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-i", mp4Path, "-i", palette, "-lavfi", `fps=${fps},scale=${w}:-2:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3`, out]);
    if (statSync(out).size <= MAX_INLINE_BYTES) return { file: "verify.gif", bytes: statSync(out).size };
  }
  return { file: existsSync(join(outDir, "verify.webp")) ? "verify.webp" : "verify.gif", bytes: 0 };
}

function compose(manifest, outDir) {
  const ffmpeg = ensureFfmpeg();
  mkdirSync(outDir, { recursive: true });
  const workDir = mkdtempSync(join(tmpdir(), "disposabl-proof-"));
  try {
    const scenes = manifest.scenes || [];
    const segs = [];
    const perDur = Math.max(2.5, Math.min(8, 22 / Math.max(1, scenes.length)));
    scenes.forEach((s, i) => {
      const out = join(workDir, `seg-${i}.mp4`);
      const before = s.before && existsSync(s.before) ? resolve(s.before) : null;
      const after = s.after && existsSync(s.after) ? resolve(s.after) : null;
      const media = s.media && existsSync(s.media) ? resolve(s.media) : null;
      if (before && after) {
        const d = Math.min(Math.max(probeDuration(before), probeDuration(after), perDur), 10);
        encodeMedia(ffmpeg, before, d, out, after);
        segs.push(out);
      } else if (after || media) {
        const src = after || media;
        const d = isVideo(src) ? Math.min(Math.max(probeDuration(src), 3), 15) : perDur;
        encodeMedia(ffmpeg, src, d, out);
        segs.push(out);
      }
    });
    if (!segs.length) throw new Error("No valid media files found to compose.");
    const mp4 = join(outDir, "verify.mp4");
    if (segs.length === 1) copyFileSync(segs[0], mp4);
    else {
      const list = join(workDir, "concat.txt");
      writeFileSync(list, segs.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
      run(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", mp4]);
    }
    const inline = exportInline(ffmpeg, mp4, outDir, workDir);
    const meta = {
      mode: manifest.mode || "before-after", title: manifest.title || "Preview Verification",
      previewUrl: manifest.previewUrl || "", platforms: [...new Set(scenes.map((s) => s.platform).filter(Boolean))],
      durationSec: Number((probeDuration(mp4) || 8).toFixed(1)), mp4File: "verify.mp4", inlineFile: inline.file,
    };
    writeFileSync(join(outDir, "verify.json"), JSON.stringify(meta, null, 2) + "\n");
    return meta;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (isImage(p) || isVideo(p)) out.push(p);
  }
  return out.sort();
}

function buildManifestFromE2e(beforeDir, afterDir, opts) {
  const before = walkFiles(beforeDir), after = walkFiles(afterDir);
  const byKey = new Map(before.map((f) => [basename(f).replace(/^(before|after)-/, ""), f]));
  const scenes = after.slice(0, 6).map((a) => {
    const key = basename(a).replace(/^(before|after)-/, "");
    return { platform: "Web", caption: key.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " "), before: byKey.get(key) || null, after: a };
  });
  return { mode: scenes.some((s) => s.before) ? "before-after" : "feature", title: opts.title || "Preview Verification", previewUrl: opts["preview-url"] || "", scenes };
}

export function findCirroLauncher() {
  const scriptName = process.platform === "win32" ? "cirro.cmd" : "cirro.sh";
  const candidates = [process.env.CAPTURE_CIRRO_BIN || process.env.CIRRO_LAUNCHER].filter((c) => c && existsSync(c));
  for (const home of [process.env.CODEX_HOME, join(homedir(), ".codex")].filter(Boolean)) {
    for (const sub of ["openai-curated-remote/capture", "openai-bundled/capture", "openai-curated/capture"]) {
      const root = join(home, "plugins/cache", sub);
      if (!existsSync(root)) continue;
      for (const ver of readdirSync(root).sort().reverse()) {
        const l = join(root, ver, "skills/cirro-setup/scripts", scriptName);
        if (existsSync(l)) candidates.push(l);
      }
    }
  }
  for (const shared of [
    join(homedir(), ".local/share/exact-boat/capture/skills/cirro-setup/scripts", scriptName),
    join("/opt/disposabl-devices/capture/skills/cirro-setup/scripts", scriptName),
  ]) if (existsSync(shared)) candidates.push(shared);

  const codexInstalled = Boolean(which("codex"));
  for (const launcher of candidates) {
    const r = process.platform === "win32"
      ? spawnSync(launcher, ["--version"], { encoding: "utf8", timeout: 10_000 })
      : spawnSync("sh", [launcher, "--version"], { encoding: "utf8", timeout: 10_000 });
    if (r.status === 0 && (r.stdout || "").trim()) return { available: true, launcher, version: r.stdout.trim(), codexInstalled };
  }
  return { available: false, launcher: null, version: null, codexInstalled, installHint: "codex plugin add capture@openai-curated-remote" };
}

function ensureCirro({ autoInstall = false } = {}) {
  const cur = findCirroLauncher();
  if (cur.available || !autoInstall || !cur.codexInstalled) return cur;
  spawnSync(which("codex"), ["plugin", "add", "capture@openai-curated-remote"], { encoding: "utf8", timeout: 90_000 });
  return findCirroLauncher();
}

function runCirro(launcher, args) {
  return process.platform === "win32" ? run(launcher, args, { timeout: 180_000 }) : run("sh", [launcher, ...args], { timeout: 180_000 });
}

export function buildCirroScreenplay({
  recordingPath, width, height, durationMs, platform, cirroEvents = [], highlights = [], beats = [],
  caption = "", accent = "#4a8fff", fps = 24, rawForCirro = true,
}) {
  const safeW = Math.max(2, Math.floor(width / 2) * 2), safeH = Math.max(2, Math.floor(height / 2) * 2);
  const totalMs = Math.max(1000, Math.floor(Number(durationMs) || 5000));
  const speed = totalMs > 26_000 ? Number((totalMs / 26_000).toFixed(2)) : 1.0;
  const storyMs = Math.max(800, Math.floor(totalMs / speed));
  const mapMs = (ms) => Math.max(0, Math.min(storyMs, Math.round(ms / speed)));
  const clampPt = (pt) => ({ x: Math.max(0, Math.min(safeW - 1, Math.round(Number(pt?.x) || 0))), y: Math.max(0, Math.min(safeH - 1, Math.round(Number(pt?.y) || 0))) });
  const btn = (b) => (["left", "middle", "right", "back", "forward"].includes(b) ? b : "left");

  const normalizedEvents = [];
  if (rawForCirro && Array.isArray(cirroEvents)) {
    for (const ev of cirroEvents) {
      if (!ev?.type) continue;
      const source_ms = Math.max(0, Math.min(totalMs - 1, Math.round(Number(ev.source_ms) || 0)));
      if ((ev.type === "move" || ev.type === "scroll") && ev.position) normalizedEvents.push({ type: ev.type, source_ms, position: clampPt(ev.position) });
      else if ((ev.type === "click" || ev.type === "double_click") && ev.position) normalizedEvents.push({ type: ev.type, source_ms, position: clampPt(ev.position), button: btn(ev.button) });
      else if (ev.type === "drag" && ev.from && ev.to) normalizedEvents.push({ type: "drag", source_ms, from: clampPt(ev.from), to: clampPt(ev.to), button: btn(ev.button) });
      else if (ev.type === "shortcut" && ev.key) normalizedEvents.push({ type: "shortcut", source_ms, key: ev.key, modifiers: Array.isArray(ev.modifiers) ? ev.modifiers.map(String) : [] });
      else if (ev.type === "typing" && ev.display?.mode) normalizedEvents.push({ type: "typing", source_ms, display: ev.display });
    }
    normalizedEvents.sort((a, b) => a.source_ms - b.source_ms);
  }

  const normalizedHighlights = (Array.isArray(highlights) ? highlights : []).flatMap((h) => {
    const r = h?.rect; if (!r) return [];
    const x = Math.max(0, Math.min(safeW - 2, Math.floor(Number(r.x) || 0))), y = Math.max(0, Math.min(safeH - 2, Math.floor(Number(r.y) || 0)));
    const w = Math.max(0, Math.min(safeW - x, Math.ceil(Number(r.width) || 0))), hp = Math.max(0, Math.min(safeH - y, Math.ceil(Number(r.height) || 0)));
    if (w < 8 || hp < 8) return [];
    const start_ms = mapMs(Number(h.startMs ?? h.start_ms) || 0);
    const end_ms = Math.min(storyMs, Math.max(start_ms + 300, mapMs(Number(h.endMs ?? h.end_ms) || start_ms + 1000)));
    return end_ms > start_ms ? [{ start_ms, end_ms, rect: { x, y, width: w, height: hp } }] : [];
  }).slice(0, 8);

  const fullCenter = { x: Math.round(safeW / 2), y: Math.round(safeH / 2) };
  const camera = [{ at_ms: 0, center: fullCenter, zoom: 1 }];
  const clickEv = normalizedEvents.find((e) => e.type === "click" || e.type === "double_click");
  const focus = clickEv
    ? { storyMs: mapMs(clickEv.source_ms), x: clickEv.position.x, y: clickEv.position.y }
    : normalizedHighlights[0]
      ? { storyMs: normalizedHighlights[0].start_ms, x: Math.round(normalizedHighlights[0].rect.x + normalizedHighlights[0].rect.width / 2), y: Math.round(normalizedHighlights[0].rect.y + normalizedHighlights[0].rect.height / 2) }
      : null;

  let coverAtMs = Math.min(storyMs - 1, Math.max(0, Math.round(storyMs * 0.35)));
  if (focus && storyMs >= 2500) {
    const zoomIn = Math.max(400, Math.min(storyMs - 1400, focus.storyMs - 150));
    const zoomOut = Math.min(storyMs - 300, zoomIn + Math.min(2400, Math.round(storyMs * 0.42)));
    if (zoomOut > zoomIn + 400) {
      camera.push({ at_ms: zoomIn, center: { x: focus.x, y: focus.y }, zoom: 1.32 }, { at_ms: zoomOut, center: fullCenter, zoom: 1 });
      coverAtMs = Math.min(storyMs - 1, Math.max(0, zoomIn + 350));
    }
  }

  const captions = [];
  let cursor = 0;
  for (const b of (Array.isArray(beats) && beats.length ? beats : caption ? [{ startMs: 0, endMs: totalMs, caption }] : [])) {
    const text = String(b?.caption || b?.text || "").trim().slice(0, 90);
    if (!text) continue;
    const s = Math.max(cursor, mapMs(Number(b.startMs ?? b.start_ms) || cursor));
    const e = Math.min(storyMs, Math.max(s + 600, mapMs(Number(b.endMs ?? b.end_ms) || totalMs)));
    if (s < storyMs && e > s) { captions.push({ start_ms: s, end_ms: e, text }); cursor = e; }
  }

  return {
    version: 1,
    recording: {
      path: resolve(recordingPath),
      platform: ["macos", "windows", "linux"].includes(platform) ? platform : (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux"),
      dimensions: { width: safeW, height: safeH },
      ...(normalizedEvents.length ? { events: normalizedEvents } : {}),
    },
    edit: {
      clips: [{ start_ms: 0, end_ms: totalMs, speed }], cover: { at_ms: coverAtMs }, camera,
      style: { accent: /^#[0-9a-fA-F]{6}$/.test(accent || "") ? accent : "#4a8fff", camera_response_ms: 520, cursor_size: 1.0 },
      ...(captions.length ? { captions } : {}),
      ...(normalizedHighlights.length ? { highlights: normalizedHighlights } : {}),
    },
    render: { width: safeW, height: safeH, fps: Math.max(12, Math.min(60, Number(fps) || 24)) },
  };
}

function renderWithCirro({ launcher, screenplay, outWebm, screenplayPath }) {
  const spPath = resolve(screenplayPath);
  mkdirSync(dirname(spPath), { recursive: true });
  mkdirSync(dirname(resolve(outWebm)), { recursive: true });
  writeFileSync(spPath, JSON.stringify(screenplay, null, 2) + "\n");
  runCirro(launcher, ["validate", spPath, "--json"]);
  return JSON.parse(runCirro(launcher, ["render", spPath, "-o", resolve(outWebm), "--json"]));
}

function resolveRepoSlug(explicit) {
  if (explicit) return explicit;
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const m = run("git", ["remote", "get-url", "origin"]).match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/);
  if (!m) throw new Error("Pass --repo owner/name.");
  return m[1];
}

function uploadGitHubAttachment({ repo, filePath, name }) {
  const abs = resolve(filePath), bytes = statSync(abs).size;
  const repoId = spawnSync("gh", ["api", `repos/${repo}`, "--jq", ".id"], { encoding: "utf8" }).stdout?.trim();
  if (!/^\d+$/.test(repoId || "")) return null;
  const res = spawnSync("gh", [
    "api", "https://uploads.github.com/user-attachments/assets", "--method", "POST", "--input", abs,
    "-f", `name=${name || basename(abs)}`, "-f", `content_type=${videoMime(abs)}`, "-F", `repository_id=${repoId}`,
    "-H", "Content-Type: application/octet-stream", "-H", `Content-Length: ${bytes}`,
    "-H", "Accept: application/vnd.github+json", "-H", "X-GitHub-Api-Version: 2022-11-28", "--jq", ".url",
  ], { encoding: "utf8", timeout: 120_000 });
  const url = (res.stdout || "").trim();
  return res.status === 0 && /^https:\/\/github\.com\/user-attachments\/assets\//.test(url) ? url : null;
}

export function buildNativeVideoBlock({ sha, videoUrl, beforeUrl, afterUrl, beforeCaption, afterCaption, caption, previewUrl, platforms, durationSec }) {
  const meta = [
    Number.isFinite(durationSec) && durationSec > 0 ? `${Math.round(durationSec)}s` : "",
    previewUrl ? `[Live preview](${previewUrl})` : "",
    platforms?.length ? platforms.join(" · ") : "",
  ].filter(Boolean);
  const lines = ["<!-- disposabl:verification:start -->", `<!-- disposabl:verification:sha=${sha} -->`, "## Verification", ""];
  if (beforeUrl && afterUrl) {
    lines.push("| Before | After |", "| --- | --- |");
    if (beforeCaption || afterCaption) lines.push(`| ${beforeCaption || "Baseline"} | ${afterCaption || "Updated"} |`);
    lines.push(`| [Watch before](${beforeUrl}) | [Watch after](${afterUrl}) |`);
  } else {
    if (caption) lines.push(caption, "");
    lines.push(videoUrl);
  }
  if (meta.length) lines.push("", meta.join(" · "));
  lines.push("<!-- disposabl:verification:end -->");
  return lines.join("\n");
}

export function buildVerificationBlock({ repo, pr, sha, meta, previewUrl, mp4Url }) {
  const inlineUrl = `https://github.com/${repo}/blob/disposabl-proof/pr-${pr}/${sha}/${meta.inlineFile}?raw=true`;
  const resolvedMp4 = mp4Url || `https://github.com/${repo}/releases/download/disposabl-proof/pr-${pr}-${sha}-verify.mp4`;
  const dur = `${Math.round(meta.durationSec)}s`;
  const parts = [`▶ [Watch HD MP4 (${dur})](${resolvedMp4})`, previewUrl && `[Live preview](${previewUrl})`, meta.platforms?.length && meta.platforms.join(" · ")].filter(Boolean);
  return ["<!-- disposabl:verification:start -->", `<!-- disposabl:verification:sha=${sha} -->`, "## Verification", "", `[![Verification video (${dur})](${inlineUrl})](${resolvedMp4})`, "", parts.join(" · "), "<!-- disposabl:verification:end -->"].join("\n");
}

export function mergePrBody(existingBody, block) {
  let body = String(existingBody || "").trimEnd();
  const re = /<!-- disposabl:verification:start -->[\s\S]*?<!-- disposabl:verification:end -->/;
  if (re.test(body)) return body.replace(re, block) + "\n";
  body = body.replace(/\n*## (?:Preview verification|Proof)\n[\s\S]*?(?=\n<!-- codesmith:footer -->|\n## |\s*$)/g, "").trimEnd();
  const idx = body.indexOf("<!-- codesmith:footer -->");
  if (idx !== -1) return `${body.slice(0, idx).trimEnd()}\n\n${block}\n\n${body.slice(idx)}\n`;
  return body ? `${body}\n\n${block}\n` : `${block}\n`;
}

function editPrBody(repo, pr, sha, existingBody, block) {
  const f = join(tmpdir(), `disposabl-pr-${pr}-${sha}.md`);
  writeFileSync(f, mergePrBody(existingBody, block));
  try { run("gh", ["pr", "edit", String(pr), "-R", repo, "--body-file", f]); } finally { rmSync(f, { force: true }); }
}

function pushProofBranch({ repo, pr, sha, dir, meta }) {
  const stage = mkdtempSync(join(tmpdir(), "disposabl-proof-git-"));
  try {
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
    const env = process.env.GITHUB_ACTIONS === "true" && token
      ? { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` }
      : process.env;
    run("git", ["init", "-q"], { cwd: stage });
    run("git", ["config", "user.name", "Disposabl Verification"], { cwd: stage });
    run("git", ["config", "user.email", "disposabl-agent@users.noreply.github.com"], { cwd: stage });
    run("git", ["remote", "add", "origin", `https://github.com/${repo}.git`], { cwd: stage });
    for (let attempt = 0; attempt < 2; attempt++) {
      const f = spawnSync("git", ["fetch", "--depth=1", "origin", "refs/heads/disposabl-proof"], { cwd: stage, env, encoding: "utf8" });
      if (f.status === 0) run("git", ["checkout", "-B", "disposabl-proof", "FETCH_HEAD"], { cwd: stage });
      else { run("git", ["checkout", "--orphan", "disposabl-proof"], { cwd: stage }); spawnSync("git", ["rm", "-rf", "--quiet", "."], { cwd: stage }); }
      const target = join(stage, `pr-${pr}`, sha);
      mkdirSync(target, { recursive: true });
      copyFileSync(join(dir, meta.inlineFile), join(target, meta.inlineFile));
      copyFileSync(join(dir, meta.mp4File), join(target, meta.mp4File));
      run("git", ["add", `pr-${pr}/${sha}`], { cwd: stage });
      if (!run("git", ["status", "--porcelain"], { cwd: stage })) return;
      run("git", ["commit", "-m", `proof: PR #${pr} (${sha})`], { cwd: stage });
      const p = spawnSync("git", ["push", "origin", "HEAD:refs/heads/disposabl-proof"], { cwd: stage, env, encoding: "utf8" });
      if (p.status === 0) return;
      if (attempt === 1) throw new Error(`Failed to push disposabl-proof: ${(p.stderr || p.stdout || "").trim()}`);
    }
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

function publish({ pr, dir, videoPath, beforeVideoPath, afterVideoPath, beforeCaption, afterCaption, caption, previewUrl, repoArg, shaArg, onlyIfMissing, dryRun, noNativeUpload }) {
  const repo = resolveRepoSlug(repoArg);
  const prData = dryRun ? { body: "", headRefOid: shaArg || "0000000" } : JSON.parse(run("gh", ["pr", "view", String(pr), "-R", repo, "--json", "body,headRefOid"]));
  const sha = (shaArg || prData.headRefOid || run("git", ["rev-parse", "HEAD"])).slice(0, 7);
  if (onlyIfMissing && (prData.body || "").includes(`<!-- disposabl:verification:sha=${sha} -->`)) {
    console.log(JSON.stringify({ skipped: true, reason: "already_published_for_sha", pr, sha })); return;
  }
  let meta = dir && existsSync(join(dir, "verify.json")) ? JSON.parse(readFileSync(join(dir, "verify.json"), "utf8")) : null;
  let primary = videoPath ? resolve(videoPath) : (meta && (meta.videoFile || meta.mp4File) ? join(dir, meta.videoFile || meta.mp4File) : null);
  const beforeVid = beforeVideoPath ? resolve(beforeVideoPath) : (meta?.beforeVideoFile ? join(dir, meta.beforeVideoFile) : null);
  const afterVid = afterVideoPath ? resolve(afterVideoPath) : (meta?.afterVideoFile ? join(dir, meta.afterVideoFile) : null);
  const effectivePreview = previewUrl || meta?.previewUrl || "", effectivePlatforms = meta?.platforms || [];

  if (beforeVid && afterVid) {
    if (dryRun) { console.log(mergePrBody(prData.body, buildNativeVideoBlock({ sha, beforeUrl: "https://github.com/user-attachments/assets/dry-before", afterUrl: "https://github.com/user-attachments/assets/dry-after", beforeCaption, afterCaption, previewUrl: effectivePreview, platforms: effectivePlatforms }))); return; }
    const bUrl = noNativeUpload ? null : uploadGitHubAttachment({ repo, filePath: beforeVid, name: `pr-${pr}-${sha}-before${extname(beforeVid) || ".mp4"}` });
    const aUrl = noNativeUpload ? null : uploadGitHubAttachment({ repo, filePath: afterVid, name: `pr-${pr}-${sha}-after${extname(afterVid) || ".mp4"}` });
    if (bUrl && aUrl) {
      editPrBody(repo, pr, sha, prData.body, buildNativeVideoBlock({ sha, beforeUrl: bUrl, afterUrl: aUrl, beforeCaption, afterCaption, previewUrl: effectivePreview, platforms: effectivePlatforms }));
      console.log(JSON.stringify({ published: true, transport: "github-attachment-pair", repo, pr: Number(pr), sha, beforeUrl: bUrl, afterUrl: aUrl }));
      return;
    }
    const fb = mkdtempSync(join(tmpdir(), "disposabl-proof-pair-"));
    try {
      compose({ mode: "before-after", title: caption || "Before vs After", previewUrl: effectivePreview, scenes: [{ platform: "Before vs After", before: beforeVid, after: afterVid }] }, fb);
      publish({ pr, dir: fb, previewUrl: effectivePreview, repoArg: repo, shaArg: sha, onlyIfMissing: false, dryRun: false, noNativeUpload: true });
      return;
    } finally { rmSync(fb, { recursive: true, force: true }); }
  }

  if (!primary || !existsSync(primary)) throw new Error("Provide --dir, --video, or --before-video + --after-video.");
  if (dryRun) { console.log(mergePrBody(prData.body, buildNativeVideoBlock({ sha, videoUrl: "https://github.com/user-attachments/assets/dry-video", caption, previewUrl: effectivePreview, platforms: effectivePlatforms, durationSec: meta?.durationSec ?? probeDuration(primary) }))); return; }

  const attached = noNativeUpload ? null : uploadGitHubAttachment({ repo, filePath: primary, name: `pr-${pr}-${sha}-verify${extname(primary) || ".mp4"}` });
  if (attached) {
    const durationSec = meta?.durationSec ?? Number((probeDuration(primary) || 0).toFixed(1));
    editPrBody(repo, pr, sha, prData.body, buildNativeVideoBlock({ sha, videoUrl: attached, caption, previewUrl: effectivePreview, platforms: effectivePlatforms, durationSec }));
    console.log(JSON.stringify({ published: true, transport: "github-attachment", repo, pr: Number(pr), sha, durationSec, videoUrl: attached }));
    return;
  }

  let workDir = dir, cleanup = false;
  if (!meta?.mp4File || !meta?.inlineFile || !existsSync(join(workDir, meta.inlineFile))) {
    workDir = mkdtempSync(join(tmpdir(), "disposabl-proof-fb-")); cleanup = true;
    const ffmpeg = ensureFfmpeg(), outMp4 = join(workDir, "verify.mp4");
    if (extname(primary).toLowerCase() === ".mp4") copyFileSync(primary, outMp4);
    else encodeMedia(ffmpeg, primary, 0, outMp4);
    meta = { durationSec: Number((probeDuration(outMp4) || 8).toFixed(1)), mp4File: "verify.mp4", inlineFile: exportInline(ffmpeg, outMp4, workDir, workDir).file, platforms: effectivePlatforms };
  }
  try {
    pushProofBranch({ repo, pr, sha, dir: workDir, meta });
    let mp4Url = `https://github.com/${repo}/blob/disposabl-proof/pr-${pr}/${sha}/${meta.mp4File}?raw=true`;
    const staged = join(workDir, `pr-${pr}-${sha}-verify.mp4`);
    copyFileSync(join(workDir, meta.mp4File), staged);
    const hasRel = spawnSync("gh", ["release", "view", "disposabl-proof", "-R", repo], { stdio: "ignore" }).status === 0;
    const relRes = hasRel
      ? spawnSync("gh", ["release", "upload", "disposabl-proof", staged, "--clobber", "-R", repo], { stdio: "ignore" })
      : spawnSync("gh", ["release", "create", "disposabl-proof", staged, "--prerelease", "--target", "disposabl-proof", "--title", "Disposabl Verification Videos", "-R", repo], { stdio: "ignore" });
    if (relRes.status === 0) mp4Url = `https://github.com/${repo}/releases/download/disposabl-proof/pr-${pr}-${sha}-verify.mp4`;
    editPrBody(repo, pr, sha, prData.body, buildVerificationBlock({ repo, pr, sha, meta, previewUrl: effectivePreview, mp4Url }));
    console.log(JSON.stringify({ published: true, transport: "disposabl-proof-branch", repo, pr: Number(pr), sha, durationSec: meta.durationSec, mp4Url }));
  } finally { if (cleanup) rmSync(workDir, { recursive: true, force: true }); }
}

async function runWalkthrough(opts, flags) {
  const outDir = resolve(opts["out-dir"] || opts.out || "");
  if (!opts.url || !outDir) throw new Error("Usage: proof-video.mjs walkthrough --url <url> --out-dir <dir>");
  mkdirSync(outDir, { recursive: true });
  const here = dirname(fileURLToPath(import.meta.url));
  const { recordWalkthrough } = await import(existsSync(join(here, "capture-walkthrough.mjs")) ? join(here, "capture-walkthrough.mjs") : "/tmp/disposabl-capture-walkthrough.mjs");
  const [wStr, hStr] = (opts.viewport || "1280x800").split("x");
  const cirro = flags.has("no-cirro") ? { available: false } : ensureCirro({ autoInstall: false });
  const rawForCirro = Boolean(cirro.available);
  const actions = opts.actions ? JSON.parse(readFileSync(resolve(opts.actions), "utf8")) : null;
  const rec = await recordWalkthrough({ url: opts.url, outDir: join(outDir, "after"), width: Number(wStr) || 1280, height: Number(hStr) || 800, fps: Number(opts.fps) || 24, actions, rawForCirro });
  if (rawForCirro) {
    const outWebm = join(outDir, "verify.webm");
    renderWithCirro({ launcher: cirro.launcher, screenplay: buildCirroScreenplay({ recordingPath: rec.mp4Path, ...rec, caption: opts.title || "", accent: opts.accent || "#4a8fff", rawForCirro: true }), outWebm, screenplayPath: join(outDir, "screenplay.json") });
    const meta = { mode: "walkthrough", renderer: "cirro", previewUrl: opts.url, platforms: ["Web"], durationSec: Number((probeDuration(outWebm) || rec.durationMs / 1000).toFixed(1)), videoFile: "verify.webm" };
    writeFileSync(join(outDir, "verify.json"), JSON.stringify(meta, null, 2) + "\n");
    return meta;
  }
  const beforeRec = opts["before-url"] ? await recordWalkthrough({ url: opts["before-url"], outDir: join(outDir, "before"), width: Number(wStr) || 1280, height: Number(hStr) || 800, fps: Number(opts.fps) || 24, actions, rawForCirro: false }) : null;
  return compose({ mode: beforeRec ? "before-after" : "feature", title: opts.title || "Preview Verification", previewUrl: opts.url, scenes: [{ platform: "Web", before: beforeRec?.mp4Path || null, after: rec.mp4Path }] }, outDir);
}

async function main() {
  const { cmd, opts, flags } = parseArgs(process.argv.slice(2));
  if (cmd === "cirro-status" || cmd === "cirro-install") { console.log(JSON.stringify(ensureCirro({ autoInstall: cmd === "cirro-install" }), null, 2)); return; }
  if (cmd === "cirro-render") {
    const outDir = resolve(opts["out-dir"] || opts.out || ""), cirro = ensureCirro({ autoInstall: !flags.has("no-install") });
    if (!cirro.available) throw new Error(`Cirro not installed. Run: ${cirro.installHint}`);
    const ev = opts.events && existsSync(resolve(opts.events)) ? JSON.parse(readFileSync(resolve(opts.events), "utf8")) : {};
    const screenplay = opts.screenplay ? JSON.parse(readFileSync(resolve(opts.screenplay), "utf8")) : buildCirroScreenplay({ recordingPath: opts.recording, width: ev.width || 1280, height: ev.height || 800, durationMs: ev.durationMs || Math.round((probeDuration(opts.recording) || 8) * 1000), ...ev, caption: opts.caption || "", accent: opts.accent || "#4a8fff", fps: Number(opts.fps) || 24 });
    const outWebm = join(outDir, "verify.webm");
    renderWithCirro({ launcher: cirro.launcher, screenplay, outWebm, screenplayPath: join(outDir, "screenplay.json") });
    const meta = { mode: "cirro-render", renderer: "cirro", videoFile: "verify.webm", durationSec: Number((probeDuration(outWebm) || 8).toFixed(1)) };
    writeFileSync(join(outDir, "verify.json"), JSON.stringify(meta, null, 2) + "\n");
    console.log(JSON.stringify(meta, null, 2)); return;
  }
  if (cmd === "walkthrough" || cmd === "codex-capture") { console.log(JSON.stringify(await runWalkthrough(opts, flags), null, 2)); return; }
  if (cmd === "compose") { console.log(JSON.stringify(compose(JSON.parse(readFileSync(resolve(opts.manifest), "utf8")), resolve(opts["out-dir"] || opts.out)), null, 2)); return; }
  if (cmd === "from-e2e") { console.log(JSON.stringify(compose(buildManifestFromE2e(resolve(opts["before-dir"]), resolve(opts["after-dir"]), opts), resolve(opts["out-dir"] || opts.out)), null, 2)); return; }
  if (cmd === "publish") {
    publish({ pr: opts.pr, dir: opts.dir ? resolve(opts.dir) : null, videoPath: opts.video, beforeVideoPath: opts["before-video"], afterVideoPath: opts["after-video"], beforeCaption: opts["before-caption"], afterCaption: opts["after-caption"], caption: opts.caption, previewUrl: opts["preview-url"], repoArg: opts.repo, shaArg: opts.sha, onlyIfMissing: flags.has("only-if-missing"), dryRun: flags.has("dry-run"), noNativeUpload: flags.has("no-native-upload") });
    return;
  }
  console.error("Usage: proof-video.mjs <cirro-status|cirro-install|cirro-render|walkthrough|compose|from-e2e|publish> ...");
  process.exit(1);
}

if (import.meta.url === `file://${resolve(process.argv[1] || "")}`) main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
