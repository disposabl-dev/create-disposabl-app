#!/usr/bin/env python3
"""Adapt the upstream Apple host for CI's Apple Silicon preview targets."""

import os
from pathlib import Path
import re
import sys
import tempfile


def atomic_write(file: Path, content: str, *, mtime=None):
    fd, tmp_name = tempfile.mkstemp(prefix=f".{file.name}.", suffix=".tmp", dir=str(file.parent))
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
        if mtime is not None:
            os.utime(tmp, (mtime, mtime))
        os.replace(tmp, file)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def edit(path, old, new, *, mtime=None):
    file = exact / path
    source = file.read_text()
    if new in source:
        return
    if source.count(old) != 1:
        raise SystemExit(f"Exact Apple cross-build compatibility changed in {path}")
    atomic_write(file, source.replace(old, new), mtime=mtime)


def patch_xcode_swift_threads(exact_root):
    """Apply the xcode-27 SwiftPM -num-threads 4 patch to host/apple/build.mjs (idempotent)."""
    bp = exact_root / "host/apple/build.mjs"
    bs = bp.read_text()
    if "'-num-threads'" in bs:
        return
    updated, count = re.subn(
        r"(const swiftArgs = \['build', '-c', swiftWhole \? 'release' : 'debug',[^\n]*?\.\.\.\(swiftWhole \? \[)([^\]]*)(\])",
        lambda m: (
            f"{m.group(1)}{m.group(2)}{', ' if m.group(2).strip() else ''}'-Xswiftc', '-num-threads', '-Xswiftc', '4'{m.group(3)}"
        ),
        bs,
        count=1,
    )
    if count == 1:
        atomic_write(bp, updated)
    else:
        print("Warning: swiftArgs pattern did not match host/apple/build.mjs; skipping -num-threads patch", file=sys.stderr)


def patch_linked_plan_ota_baker(exact_root):
    """Use the prebuilt host baker when EXACT_OTA_TOOLS_READY=1 (idempotent)."""
    if os.environ.get("EXACT_OTA_TOOLS_READY") != "1":
        return
    edit(
        "scripts/linked-plan.mjs",
        "export function appleBakeTool(env, cargoArgs) {",
        """export function appleBakeTool(env, cargoArgs) {
  if (process.env.EXACT_OTA_TOOLS_READY === '1' && process.env.EXACT_REF) {
    const cached = resolve(process.env.HOME, '.cache/exact/ota-tools', process.env.EXACT_REF, 'exact-js-bake');
    if (existsSync(cached)) return cached;
  }""",
    )


def patch_macos_app_target():
    edit(
        "scripts/app.mjs",
        "  if (platform === 'ios') return 'aarch64-apple-ios';\n  // Ask the pinned toolchain",
        "  if (platform === 'ios') return 'aarch64-apple-ios';\n"
        "  if (platform === 'macos' && process.platform === 'linux') return 'aarch64-apple-darwin';\n"
        "  // Ask the pinned toolchain",
    )


exact = Path(sys.argv[1])
platform = sys.argv[2]
if platform == "shared":
    # Non-receipt shared scripts safe to patch once upfront before parallel fan-out so
    # Android/Linux/Web never race against writes to scripts/app.mjs or scripts/linked-plan.mjs.
    patch_macos_app_target()
    patch_linked_plan_ota_baker(exact)
    sys.exit(0)
if platform == "ios-xcode":
    patch_xcode_swift_threads(exact)
    patch_linked_plan_ota_baker(exact)
    sys.exit(0)
edit(
    "packages/contacts/apple/ContactStore.swift",
    "    @State private var shown = true",
    "    private typealias PickerState = SwiftUI.State<Bool>\n"
    "    @PickerState private var shown = true",
    # This iOS patch runs after the checkout stamps SDK inputs for cache reuse.
    mtime=1577836800 if platform == "ios" else None,  # 2020-01-01 00:00:00 UTC
)
# The native workflow already restores the host baker from this exact SDK revision.
# Let Apple targets keep their SQLite flags while the Linux baker runs independently.
if platform in ("ios", "macos"):
    patch_linked_plan_ota_baker(exact)
if platform == "macos":
    patch_macos_app_target()
    edit(
        "host/apple/build.mjs",
        "export const macTriple = `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx`;",
        "const macArch = process.platform === 'linux' || process.arch === 'arm64' ? 'arm64' : 'x86_64';\n"
        "export const macTriple = `${macArch}-apple-macosx`;",
    )
    edit(
        "host/apple/build.mjs",
        "  const macArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';\n  const simulatorArch",
        "  // macArch follows the Apple Silicon cross target above.\n"
        "  const simulatorArch",
    )
    edit(
        "host/apple/build.mjs",
        "    webArgs.push('-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos${targets.macos}`);",
        "    webArgs.push('-target', `${macTriple}${targets.macos}`);",
    )
    edit(
        "host/apple/bundle.mjs",
        "target: process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'",
        "target: process.platform === 'linux' || process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'",
    )
    # iconutil's .icns output is a container of PNG icon sizes.
    edit(
        "host/apple/assets.mjs",
        "    run('iconutil', ['-c', 'icns', set, '-o', resolve(dir, 'AppIcon.icns')], { stdio: 'ignore' });",
        """    const out = resolve(dir, 'AppIcon.icns');
    if (process.platform === 'linux') {
      const entries = [
        ['icp4', 16], ['icp5', 32], ['ic07', 128], ['ic08', 256], ['ic09', 512],
        ['ic11', 16, '@2x'], ['ic12', 32, '@2x'], ['ic13', 128, '@2x'], ['ic14', 256, '@2x'], ['ic10', 512, '@2x'],
      ];
      const chunk = (type, bytes) => {
        const header = Buffer.alloc(8);
        header.write(type, 'ascii');
        header.writeUInt32BE(8 + bytes.length, 4);
        return Buffer.concat([header, bytes]);
      };
      const icons = entries.map(([type, size, scale = '']) =>
        chunk(type, readFileSync(resolve(set, `icon_${size}x${size}${scale}.png`))));
      writeFileSync(out, chunk('icns', Buffer.concat(icons)));
    } else {
      run('iconutil', ['-c', 'icns', set, '-o', out], { stdio: 'ignore' });
    }""",
    )
