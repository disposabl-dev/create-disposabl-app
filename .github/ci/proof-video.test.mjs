import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { buildCirroScreenplay, buildNativeVideoBlock, buildVerificationBlock, findCirroLauncher, mergePrBody } from "./proof-video.mjs";

test("buildNativeVideoBlock renders standalone native GitHub video player cleanly", () => {
  const block = buildNativeVideoBlock({
    sha: "abc1234",
    videoUrl: "https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555",
    previewUrl: "https://demo-pr-1.disposabl.xyz",
    platforms: ["Desktop Web (1280×800)", "iOS"],
    durationSec: 12.4,
  });
  assert.match(block, /<!-- disposabl:verification:sha=abc1234 -->/);
  assert.match(block, /^https:\/\/github\.com\/user-attachments\/assets\/11111111/m);
  assert.match(block, /12s · \[Live preview\]\(https:\/\/demo-pr-1\.disposabl\.xyz\) · Desktop Web \(1280×800\) · iOS/);
});

test("buildNativeVideoBlock renders side-by-side Before / After table players", () => {
  const block = buildNativeVideoBlock({
    sha: "def5678",
    beforeUrl: "https://github.com/user-attachments/assets/before-id",
    afterUrl: "https://github.com/user-attachments/assets/after-id",
    beforeCaption: "Old footer links visible",
    afterCaption: "Footer links removed cleanly",
    previewUrl: "https://demo-pr-2.disposabl.xyz",
  });
  assert.match(block, /\| Before \| After \|/);
  assert.match(block, /\| Old footer links visible \| Footer links removed cleanly \|/);
  assert.match(block, /\| \[Watch before\]\(https:\/\/github\.com\/user-attachments\/assets\/before-id\) \| \[Watch after\]\(https:\/\/github\.com\/user-attachments\/assets\/after-id\) \|/);
});

test("mergePrBody replaces existing managed verification block without duplicating", () => {
  const oldBlock = buildVerificationBlock({
    repo: "disposabl-dev/demo",
    pr: 5,
    sha: "1111111",
    meta: { durationSec: 8, inlineFile: "verify.webp", platforms: ["Web"] },
    previewUrl: "https://demo-pr-5.disposabl.xyz",
  });
  const newBlock = buildNativeVideoBlock({
    sha: "2222222",
    videoUrl: "https://github.com/user-attachments/assets/new-id",
    previewUrl: "https://demo-pr-5.disposabl.xyz",
  });
  const merged = mergePrBody(`Summary line.\n\n${oldBlock}\n`, newBlock);
  assert.equal((merged.match(/<!-- disposabl:verification:start -->/g) || []).length, 1);
  assert.match(merged, /sha=2222222/);
  assert.doesNotMatch(merged, /sha=1111111/);
});

test("findCirroLauncher returns structured status across all harnesses", () => {
  const status = findCirroLauncher();
  assert.equal(typeof status.available, "boolean");
  assert.equal(typeof status.codexInstalled, "boolean");
  if (status.available) {
    assert.ok(status.launcher);
    assert.ok(status.version);
  } else {
    assert.match(status.installHint, /capture@openai-curated-remote/);
  }
});

test("buildCirroScreenplay generates valid Cirro v1 screenplays with clamped geometry and camera zoom", () => {
  const sp = buildCirroScreenplay({
    recordingPath: "/tmp/example.mp4",
    width: 1280,
    height: 800,
    durationMs: 6400,
    platform: "macos",
    cirroEvents: [
      { type: "click", source_ms: 2100, position: { x: 640, y: 310 }, button: "left" },
      { type: "move", source_ms: 200, position: { x: -10, y: 9000 } },
      { type: "typing", source_ms: 3500, display: { mode: "count", characters: 8 } },
    ],
    highlights: [{ startMs: 1800, endMs: 3200, rect: { x: 560, y: 270, width: 160, height: 80 } }],
    beats: [
      { startMs: 0, endMs: 2500, caption: "Open the preview page" },
      { startMs: 2500, endMs: 6000, caption: "Click primary action" },
    ],
    accent: "#58c98a",
    fps: 24,
    rawForCirro: true,
  });
  assert.equal(sp.version, 1);
  assert.equal(sp.recording.events.length, 3);
  assert.equal(sp.recording.events[0].type, "move");
  assert.equal(sp.recording.events[0].position.x, 0);
  assert.equal(sp.recording.events[0].position.y, 799);
  assert.equal(sp.edit.camera.length, 3);
  assert.equal(sp.edit.camera[0].zoom, 1);
  assert.ok(sp.edit.camera[1].zoom > 1.2);
  assert.equal(sp.edit.camera[2].zoom, 1);
  assert.ok(sp.edit.cover.at_ms >= 0 && sp.edit.cover.at_ms < 6400);
  assert.equal(sp.edit.captions.length, 2);
  assert.equal(sp.edit.style.accent, "#58c98a");

  // If Cirro + ffmpeg are installed on this host, validate & render end-to-end with the real Cirro binary.
  const cirro = findCirroLauncher();
  const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
  if (cirro.available && hasFfmpeg) {
    const dir = mkdtempSync(join(tmpdir(), "disposabl-cirro-test-"));
    try {
      const mp4 = join(dir, "raw.mp4");
      const enc = spawnSync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "color=c=#111318:s=640x360:d=3.2",
        "-pix_fmt", "yuv420p", mp4,
      ], { encoding: "utf8" });
      assert.equal(enc.status, 0, enc.stderr);
      const liveSp = buildCirroScreenplay({
        recordingPath: mp4,
        width: 640,
        height: 360,
        durationMs: 3200,
        platform: "macos",
        cirroEvents: [
          { type: "move", source_ms: 100, position: { x: 100, y: 120 } },
          { type: "click", source_ms: 1100, position: { x: 320, y: 180 }, button: "left" },
        ],
        highlights: [{ startMs: 900, endMs: 2100, rect: { x: 260, y: 140, width: 120, height: 80 } }],
        beats: [{ startMs: 0, endMs: 3000, caption: "Verify Cirro render pipeline" }],
        fps: 24,
        rawForCirro: true,
      });
      const spPath = join(dir, "screenplay.json");
      const outWebm = join(dir, "out.webm");
      writeFileSync(spPath, JSON.stringify(liveSp, null, 2));
      const val = spawnSync("sh", [cirro.launcher, "validate", spPath, "--json"], { encoding: "utf8" });
      assert.equal(val.status, 0, `cirro validate failed: ${val.stderr || val.stdout}`);
      const ren = spawnSync("sh", [cirro.launcher, "render", spPath, "-o", outWebm, "--json"], { encoding: "utf8" });
      assert.equal(ren.status, 0, `cirro render failed: ${ren.stderr || ren.stdout}`);
      assert.ok(existsSync(outWebm));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("boat.sh provisions ffmpeg and OpenAI Capture plugin for Boat sandbox parity", () => {
  const boatSh = readFileSync(resolve(".github/ci/boat.sh"), "utf8");
  assert.match(boatSh, /codex plugin add capture@openai-curated-remote/);
  assert.match(boatSh, /install -y --no-install-recommends ffmpeg/);
});

test("proof-video.mjs and capture-walkthrough.mjs pass syntax checks", () => {
  for (const script of [
    ".github/ci/proof-video.mjs",
    ".github/ci/capture-walkthrough.mjs",
    "packages/skills/disposabl-verify-preview/scripts/proof-video.mjs",
    "packages/skills/disposabl-verify-preview/scripts/capture-walkthrough.mjs",
  ]) {
    const res = spawnSync("node", ["--check", resolve(script)], { encoding: "utf8" });
    assert.equal(res.status, 0, `${script}: ${res.stderr}`);
  }
});
