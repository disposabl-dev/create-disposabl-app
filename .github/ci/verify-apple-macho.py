#!/usr/bin/env python3
"""Zero-dependency Mach-O arm64 + platform + Info.plist bundle verifier (no llvm-23 required)."""
import plistlib, struct, subprocess, sys
from pathlib import Path

bundle, platform, expected_id = sys.argv[1:4]
is_mac = platform == "macos"
root = Path(bundle) / "Contents" if is_mac else Path(bundle)
plist = plistlib.loads((root / "Info.plist").read_bytes())
exe, bid = plist.get("CFBundleExecutable", ""), plist.get("CFBundleIdentifier", "")
if bid != expected_id: raise SystemExit(f"CFBundleIdentifier mismatch: expected {expected_id}, got {bid}")
if not exe or "/" in exe: raise SystemExit(f"Invalid CFBundleExecutable: {exe!r}")

binary = (root / "MacOS" / exe) if is_mac else (root / exe)
data = binary.read_bytes()
magic, cputype, _, _, ncmds, _ = struct.unpack_from("<IIIIII", data, 0)
if magic != 0xFEEDFACF: raise SystemExit(f"Not a thin 64-bit Mach-O: {magic:#x}")
if cputype != 0x0100000C: raise SystemExit(f"Not arm64 Mach-O: {cputype:#x}")

want_plat, found_plat, off = (1 if is_mac else 2), None, 32
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", data, off)
    if cmd == 0x32:
        found_plat = struct.unpack_from("<I", data, off + 8)[0]
        break
    off += cmdsize
if found_plat != want_plat: raise SystemExit(f"Mach-O platform mismatch: expected {want_plat}, got {found_plat}")
if is_mac and "ADHOC" not in subprocess.check_output(["rcodesign", "print-signature-info", "--config-file", "/dev/null", str(binary)], text=True):
    raise SystemExit("macOS binary missing ADHOC code signature")
print(f"verified {platform} bundle: id={bid} exe={exe} arch=arm64 platform={found_plat}")
