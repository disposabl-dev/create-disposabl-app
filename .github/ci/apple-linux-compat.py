#!/usr/bin/env python3
"""Adapt the upstream Apple host for CI's Apple Silicon preview targets."""
import os, re, sys, tempfile
from pathlib import Path

def atomic_write(file: Path, content: str, *, mtime=None):
    fd, name = tempfile.mkstemp(prefix=f".{file.name}.", suffix=".tmp", dir=str(file.parent))
    tmp = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as h: h.write(content)
        if mtime is not None: os.utime(tmp, (mtime, mtime))
        os.replace(tmp, file)
    except Exception:
        tmp.unlink(missing_ok=True); raise

def edit(path, old, new, *, mtime=None):
    file = exact / path
    src = file.read_text()
    if new in src: return
    if src.count(old) != 1: raise SystemExit(f"Exact Apple cross-build compatibility changed in {path}")
    atomic_write(file, src.replace(old, new), mtime=mtime)

def patch_xcode_swift_threads():
    bp = exact / "host/apple/build.mjs"
    bs = bp.read_text()
    if "'-num-threads'" in bs: return
    pat = r"(const swiftArgs = \['build', '-c', swiftWhole \? 'release' : 'debug',[^\n]*?\.\.\.\(swiftWhole \? \[)([^\]]*)(\])"
    updated, n = re.subn(pat, lambda m: f"{m.group(1)}{m.group(2)}{', ' if m.group(2).strip() else ''}'-Xswiftc', '-num-threads', '-Xswiftc', '4'{m.group(3)}", bs, count=1)
    if n == 1: atomic_write(bp, updated)
    else: print("Warning: swiftArgs pattern did not match host/apple/build.mjs; skipping -num-threads patch", file=sys.stderr)

def patch_ota_baker():
    if os.environ.get("EXACT_OTA_TOOLS_READY") != "1": return
    edit("scripts/linked-plan.mjs", "export function appleBakeTool(env, cargoArgs) {",
         "export function appleBakeTool(env, cargoArgs) {\n"
         "  if (process.env.EXACT_OTA_TOOLS_READY === '1' && process.env.EXACT_REF) {\n"
         "    const cached = resolve(process.env.HOME, '.cache/exact/ota-tools', process.env.EXACT_REF, 'exact-js-bake');\n"
         "    if (existsSync(cached)) return cached;\n  }")

def patch_macos_target():
    edit("scripts/app.mjs",
         "  if (platform === 'ios') return 'aarch64-apple-ios';\n  // Ask the pinned toolchain",
         "  if (platform === 'ios') return 'aarch64-apple-ios';\n  if (platform === 'macos' && process.platform === 'linux') return 'aarch64-apple-darwin';\n  // Ask the pinned toolchain")

exact, platform = Path(sys.argv[1]), sys.argv[2]
if platform == "shared":
    patch_macos_target(); patch_ota_baker(); sys.exit(0)
if platform == "ios-xcode":
    patch_xcode_swift_threads(); patch_ota_baker(); sys.exit(0)

edit("packages/contacts/apple/ContactStore.swift", "    @State private var shown = true",
     "    private typealias PickerState = SwiftUI.State<Bool>\n    @PickerState private var shown = true",
     mtime=1577836800 if platform == "ios" else None)
if platform in ("ios", "macos"): patch_ota_baker()
if platform == "macos":
    patch_macos_target()
    icns_linux = (
        "    const out = resolve(dir, 'AppIcon.icns');\n    if (process.platform === 'linux') {\n"
        "      const entries = [['icp4',16],['icp5',32],['ic07',128],['ic08',256],['ic09',512],['ic11',16,'@2x'],['ic12',32,'@2x'],['ic13',128,'@2x'],['ic14',256,'@2x'],['ic10',512,'@2x']];\n"
        "      const chunk = (t, b) => { const h = Buffer.alloc(8); h.write(t, 'ascii'); h.writeUInt32BE(8 + b.length, 4); return Buffer.concat([h, b]); };\n"
        "      writeFileSync(out, chunk('icns', Buffer.concat(entries.map(([t, s, sc = '']) => chunk(t, readFileSync(resolve(set, `icon_${s}x${s}${sc}.png`)))))));\n"
        "    } else { run('iconutil', ['-c', 'icns', set, '-o', out], { stdio: 'ignore' }); }"
    )
    for rel, old, new in [
        ("host/apple/build.mjs", "export const macTriple = `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx`;", "const macArch = process.platform === 'linux' || process.arch === 'arm64' ? 'arm64' : 'x86_64';\nexport const macTriple = `${macArch}-apple-macosx`;"),
        ("host/apple/build.mjs", "  const macArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';\n  const simulatorArch", "  // macArch follows the Apple Silicon cross target above.\n  const simulatorArch"),
        ("host/apple/build.mjs", "    webArgs.push('-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos${targets.macos}`);", "    webArgs.push('-target', `${macTriple}${targets.macos}`);"),
        ("host/apple/bundle.mjs", "target: process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'", "target: process.platform === 'linux' || process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'"),
        ("host/apple/assets.mjs", "    run('iconutil', ['-c', 'icns', set, '-o', resolve(dir, 'AppIcon.icns')], { stdio: 'ignore' });", icns_linux),
    ]:
        edit(rel, old, new)
