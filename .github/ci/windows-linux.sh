#!/usr/bin/env bash
# Ubuntu x86_64 cross-compilation toolchain for Exact Windows x64 (`x86_64-pc-windows-msvc`).
XWIN_VERSION=0.10.0
XWIN_URL="https://github.com/Jake-Shadle/xwin/releases/download/${XWIN_VERSION}/xwin-${XWIN_VERSION}-x86_64-unknown-linux-musl.tar.gz"
XWIN_SHA_URL="${XWIN_URL}.sha256"

windows_linux_root() { echo "${EXACT_WINDOWS_ROOT:-$HOME/.cache/exact-windows}"; }

windows_linux_env() {
  local win_root xwin_dir redist_dir cflags
  win_root=$(windows_linux_root) xwin_dir="$win_root/xwin"
  redist_dir=$(find "$win_root/redist" -maxdepth 5 -type d -path '*/VC/Redist/MSVC/*' 2>/dev/null | sort -V | tail -n 1 || true)
  export EXACT_WINDOWS_ROOT="$win_root" EXACT_WINDOWS_WINEPREFIX="${EXACT_WINDOWS_WINEPREFIX:-$win_root/wineprefix}" PATH="$win_root/bin:$PATH"
  [[ -z "$redist_dir" ]] || export VCToolsRedistDir="$redist_dir"
  export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=lld-link CC_x86_64_pc_windows_msvc=clang-cl CXX_x86_64_pc_windows_msvc=clang-cl AR_x86_64_pc_windows_msvc=llvm-lib
  export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS="-Lnative=${xwin_dir}/crt/lib/x86_64 -Lnative=${xwin_dir}/sdk/lib/um/x86_64 -Lnative=${xwin_dir}/sdk/lib/ucrt/x86_64"
  cflags="--target=x86_64-pc-windows-msvc -Wno-unused-command-line-argument -D_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH /imsvc ${xwin_dir}/crt/include /imsvc ${xwin_dir}/sdk/include/ucrt /imsvc ${xwin_dir}/sdk/include/um /imsvc ${xwin_dir}/sdk/include/shared"
  export CFLAGS_x86_64_pc_windows_msvc="$cflags" CXXFLAGS_x86_64_pc_windows_msvc="$cflags"
}

windows_linux_install_deps() {
  local need=() need_wine=0 pair
  for pair in clang-cl:clang lld-link:lld llvm-lib:llvm msiextract:msitools unzip:unzip zip:zip; do
    command -v "${pair%%:*}" >/dev/null 2>&1 || need+=("${pair#*:}")
  done
  command -v wine64 >/dev/null 2>&1 || command -v wine >/dev/null 2>&1 || need_wine=1
  if (( ${#need[@]} > 0 || need_wine )); then
    sudo apt-get -qq update
    (( ${#need[@]} == 0 )) || sudo NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends "${need[@]}" >/dev/null
    (( need_wine == 0 )) || sudo NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends wine64 wine >/dev/null
  fi
}

windows_linux_write_fxc_shim() {
  local win_root=$1; mkdir -p "$win_root/bin"
  command -v clang-cl >/dev/null 2>&1 || ln -sfn "$(command -v clang-cl-18 || command -v clang-18 || command -v clang)" "$win_root/bin/clang-cl"
  command -v lld-link >/dev/null 2>&1 || ln -sfn "$(command -v lld-link-18 || command -v lld-18 || command -v lld)" "$win_root/bin/lld-link"
  command -v llvm-lib >/dev/null 2>&1 || ln -sfn "$(command -v llvm-lib-18 || command -v llvm-ar-18 || command -v llvm-ar)" "$win_root/bin/llvm-lib"
  cat > "$win_root/bin/fxc.exe" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
win_root="${EXACT_WINDOWS_ROOT:?}"
export WINEDEBUG="${WINEDEBUG:--all}" WINEARCH=win64 DISPLAY="" WINEDLLOVERRIDES="mscoree,mshtml=;d3dcompiler_47=n,b" WINEPREFIX="${EXACT_WINDOWS_WINEPREFIX:-$win_root/wineprefix}"
mkdir -p "$WINEPREFIX"
wine_bin=$(command -v wine64 || command -v wine || { [[ -x /usr/lib/wine/wine64 ]] && echo /usr/lib/wine/wine64; })
to_win() { local abs; abs=$(realpath -m "$1"); printf 'Z:%s' "${abs//\//\\}"; }
args=() convert_next=0
for arg in "$@"; do
  if (( convert_next )); then args+=("$(to_win "$arg")"); convert_next=0
  elif [[ "$arg" =~ ^/F[ohcde]$ ]]; then args+=("$arg"); convert_next=1
  elif [[ "$arg" == /*/* ]] || [[ "$arg" != /* && -e "$arg" ]]; then args+=("$(to_win "$arg")")
  else args+=("$arg"); fi
done
exec "$wine_bin" "$win_root/fxc/fxc.exe" "${args[@]}"
SHIM
  chmod +x "$win_root/bin/fxc.exe" && ln -sfn "$win_root/bin/fxc.exe" "$win_root/bin/fxc"
}

windows_linux() {
  local action=${1:?Expected prepare or env} win_root work
  win_root=$(windows_linux_root)
  [[ "$action" == env ]] && { windows_linux_env; return 0; }
  windows_linux_install_deps; mkdir -p "$win_root"/{bin,fxc,redist}

  if [[ ! -f "$win_root/xwin/.ready-v${XWIN_VERSION}" ]]; then
    work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-xwin.XXXXXX")
    (
      set -euo pipefail; trap 'rm -rf "$work"' EXIT
      curl -fsSL --retry 3 "$XWIN_URL" -o "$work/xwin.tar.gz"
      printf '%s  %s\n' "$(curl -fsSL --retry 3 "$XWIN_SHA_URL" | awk '{print $1}')" "$work/xwin.tar.gz" | sha256sum -c -
      tar -xzf "$work/xwin.tar.gz" --strip-components=1 -C "$work"
      rm -rf "$win_root/xwin"
      "$work/xwin" --accept-license --arch x86_64 --cache-dir "$work/cache" splat --output "$win_root/xwin"
      touch "$win_root/xwin/.ready-v${XWIN_VERSION}"
    )
  fi

  if [[ ! -f "$win_root/fxc/fxc.exe" || ! -f "$win_root/fxc/d3dcompiler_47.dll" || -z "$(find "$win_root/redist" -name vcruntime140.dll -print -quit 2>/dev/null)" ]]; then
    work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-win-sdk.XXXXXX")
    (
      set -euo pipefail; trap 'rm -rf "$work"' EXIT
      python3 - "$work" "$win_root" <<'PY'
import json, re, shutil, subprocess, sys, urllib.request, zipfile
from pathlib import Path
work, win_root = Path(sys.argv[1]), Path(sys.argv[2])
def fetch(url, dest=None):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "disposabl-exact-ci/1.0"}), timeout=60) as r: data = r.read()
    if dest is not None: dest.write_bytes(data)
    return data
ch = json.loads(fetch("https://aka.ms/vs/17/release/channel"))
man = json.loads(fetch(next(i["payloads"][0]["url"] for i in ch["channelItems"] if i.get("id") == "Microsoft.VisualStudio.Manifests.VisualStudio")))
vk = lambda s: [int(x) for x in re.findall(r"\d+", s)]
fetch(sorted((p for p in man["packages"] if re.match(r"^Microsoft\.VC\.\d+\.\d+\.\d+\.\d+\.CRT\.Redist\.X64\.base$", p.get("id", "")) and p.get("payloads")), key=lambda p: vk(p.get("version", "0")))[-1]["payloads"][0]["url"], work / "crt-redist.vsix")
redist = win_root / "redist"; shutil.rmtree(redist, ignore_errors=True); redist.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(work / "crt-redist.vsix") as z:
    for n in z.namelist():
        if "/x64/Microsoft.VC" in n and n.lower().endswith(".dll") and "/debug_nonredist/" not in n:
            t = redist / n; t.parent.mkdir(parents=True, exist_ok=True); t.write_bytes(z.read(n))
sdk = sorted((p for p in man["packages"] if p.get("id", "").startswith("Win11SDK_10.0.") and p.get("payloads")), key=lambda p: vk(p.get("id", "0")))[-1]
pbn = {Path(pl["fileName"].replace("\\", "/")).name: pl["url"] for pl in sdk["payloads"]}
msi, mdir, edir = "Windows SDK for Windows Store Apps Tools-x86_en-us.msi", work / "msi", work / "extracted"
mdir.mkdir(parents=True, exist_ok=True); edir.mkdir(parents=True, exist_ok=True)
mb = fetch(pbn[msi], mdir / msi)
for cab in sorted({c.decode() for c in re.findall(rb"[a-f0-9]{32}\.cab", mb)}):
    if cab in pbn: fetch(pbn[cab], mdir / cab)
subprocess.run(["msiextract", "-C", str(edir), str(mdir / msi)], check=True, stdout=subprocess.DEVNULL)
fxc = win_root / "fxc"; fxc.mkdir(parents=True, exist_ok=True)
def is_pe64(p):
    d = p.read_bytes(); pe = int.from_bytes(d[0x3c:0x40], "little") if len(d) >= 0x40 and d[:2] == b"MZ" else -1
    return 0 <= pe <= len(d) - 6 and d[pe:pe+4] == b"PE\0\0" and int.from_bytes(d[pe+4:pe+6], "little") == 0x8664
for w in ("fxc.exe", "d3dcompiler_47.dll"):
    m = [p for p in edir.rglob("*") if p.is_file() and p.name.lower() == w]
    shutil.copy2(([p for p in m if is_pe64(p)] or [p for p in m if "x64" in [x.lower() for x in p.parts]] or m)[0], fxc / w)
for dll in redist.rglob("*.dll"): shutil.copy2(dll, fxc / dll.name)
PY
    )
  fi

  windows_linux_write_fxc_shim "$win_root"; windows_linux_env
  local t; t=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-fxc-test.XXXXXX")
  printf 'float4 main() : SV_Position { return float4(0,0,0,1); }\n' > "$t/t.hlsl"
  if ! "$win_root/bin/fxc.exe" /nologo /T vs_5_0 /E main /Fo "$t/t.dxbc" "$t/t.hlsl"; then
    echo "fxc.exe self-test failed; re-running with WINEDEBUG=err+all:" >&2
    WINEDEBUG=err+all "$win_root/bin/fxc.exe" /nologo /T vs_5_0 /E main /Fo "$t/t.dxbc" "$t/t.hlsl" >&2 || true
    file "$win_root/fxc/fxc.exe" "$win_root/fxc/d3dcompiler_47.dll" >&2 || true
    rm -rf "$t"; exit 1
  fi
  test -s "$t/t.dxbc" && rm -rf "$t"
}
