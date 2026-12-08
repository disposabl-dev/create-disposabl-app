#!/usr/bin/env bash
# Builds and publishes the compact Exact R2 repack kit + Universal SuperBases + pre-warmed game caches.
set -euo pipefail
PART=${1:?Expected common|ios|macos|android|linux|windows|game-*}
: "${EXACT:?}" "${EXACT_REF:?}"
candidate_dir=${EXACT_REPACK_CANDIDATE_DIR:-}
if [[ -n "$candidate_dir" ]]; then
  [[ "$candidate_dir" == /* && ( "$PART" == android || "$PART" == ios ) ]] || { echo 'EXACT_REPACK_CANDIDATE_DIR requires an absolute path and the Android or iOS build.' >&2; exit 2; }
  mkdir -p "$candidate_dir"
else : "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"; fi
R2_PREFIX=${R2_PREFIX:-v2} R2_KEEP_VERSIONS=${R2_KEEP_VERSIONS:-2}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
VERSION="$(date -u +%Y%m%d%H%M%S)-${EXACT_REF:0:10}" VERSION_PREFIX="versions/${PART}/${VERSION}"

r2_upload() {
  RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  rclone copyto --s3-disable-checksum --s3-upload-cutoff 200M "$1" "r2:${R2_BUCKET}/${R2_PREFIX}/${2}"
}
r2_publish_pointer_and_prune() {
  local ptr="$WORK/current-${PART}.json"
  jq -n --arg slot "$PART" --arg ver "$VERSION" --arg ref "$EXACT_REF" --arg prefix "$VERSION_PREFIX" '{slot:$slot,version:$ver,ref:$ref,prefix:$prefix}+(if $slot=="android" then {splitBake:true} else {} end)' > "$ptr"
  r2_upload "$ptr" "current/${PART}.json"
  bash "$SCRIPT_DIR/r2-prune.sh" slot "$PART" "$R2_KEEP_VERSIONS"
}
publish_game_if_enabled() { [[ "${EXACT_SKIP_GAME_CACHE:-0}" == 1 ]] || bash "$SCRIPT_DIR/game-cache.sh" publish "$1"; }
rust_pin() { bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT+"/rust-toolchain.toml").text()).toolchain.channel)'; }
setup_apple_env() {
  local plat=$1 ar=${EXACT_APPLE_ROOT:-$RUNNER_TEMP/exact-apple}
  source "$SCRIPT_DIR/apple-linux.sh"; apple_linux build "$plat" "$SCRIPT_DIR"
  export EXACT_APPLE_SDK="$ar/$plat" EXACT_APPLE_LLVM_BIN=/usr/lib/llvm-23/bin PATH="$ar/bin:$ar/swift/usr/bin:/usr/lib/llvm-23/bin:$PATH"
}

make_superbase_app() {
  local base_app=$1 platform=$2 pkgs=() pkg pubkey
  while IFS= read -r pkg; do [[ -z "$pkg" ]] || pkgs+=("$pkg"); done < <(bun -e 'import {readdirSync,existsSync,readFileSync} from "node:fs"; import {resolve} from "node:path"; const [e,p]=process.argv.slice(1), s=p==="android"?"android":"apple", skip=new Set(p==="android"?["push"]:p==="macos"?["barcode-detection","face-detection","text-detection"]:[]); for(const n of readdirSync(resolve(e,"packages")).sort()){ if(skip.has(n)) continue; const f=resolve(e,"packages",n,s,"exact.json"); if(!existsSync(f)) continue; const m=JSON.parse(readFileSync(f,"utf8")); if(Array.isArray(m.targets)&&!m.targets.includes(p)) continue; console.log(n); }' "$EXACT" "$platform")
  echo "SuperBase ($platform): pre-compiling ${#pkgs[@]} @exact/* native packages"
  rm -rf "$base_app" && bun "$EXACT/scripts/exact.mjs" new "$base_app" --with ios,mac,android --name TemplateBase --bundle-id dev.disposabl.templatebase >/dev/null
  cd "$base_app"; mkdir -p assets; cp "$EXACT/apps/spark/assets/icon.png" assets/icon.png
  pubkey=$(bun -e 'const {generateKeyPairSync}=require("node:crypto");console.log(generateKeyPairSync("ed25519").publicKey.export({format:"der",type:"spki"}).subarray(-32).toString("base64"))')
  jq --arg pk "$pubkey" '.icons=[{src:"assets/icon.png",type:"image/png",sizes:"1024x1024"}] | .deploy={activate:"immediate",store:{ios:"A",macos:"A",android:"A"},channel:"base",channels:{base:"appdrop"},signing:{key:"ci",keys:{ci:$pk}}}' app.json > /tmp/sb-app.json && mv /tmp/sb-app.json app.json
  python3 -c 'import json,sys; e,ps=sys.argv[1],sys.argv[2:]; print(json.dumps({"name":"templatebase","private":True,"dependencies":{f"@exact/{p}":f"file:{e}/packages/{p}" for p in ps}},indent=2))' "$EXACT" "${pkgs[@]}" > package.json
  bun install --silent
  python3 -c 'from pathlib import Path; import sys; p=Path(sys.argv[1]); s=p.read_text(); o="moduleInterfaces(app).filter(i=>extensions[i.name.split(\x27/\x27).at(-1)] === i.name)"; n="moduleInterfaces(app).filter(i=>process.env.EXACT_SUPERBASE_ALL_EXTS===\x271\x27 || extensions[i.name.split(\x27/\x27).at(-1)] === i.name)"; o in s and p.write_text(s.replace(o,n))' "$EXACT/js/bake/src/typescript.mjs"
  EXACT_SUPERBASE_ALL_EXTS=1 bun -e 'const {appleImplementations,androidImplementations}=await import(process.env.EXACT+"/js/bake/src/typescript.mjs"); const p=process.argv[1], impls=p==="android"?androidImplementations(process.cwd(),{}):appleImplementations(process.cwd(),p,{},[]), names=[...new Set(impls.map(x=>x.extension))].sort(); if(names.length<15) throw new Error(`Expected >=15 native modules for ${p}, got ${names.length}`); await Bun.write("base-extensions.json", JSON.stringify(names,null,2)+"\n")' "$platform"
}

WORK=$(mktemp -d "${RUNNER_TEMP:-/tmp}/r2-publish.XXXXXX"); trap 'rm -rf "$WORK"' EXIT

case "$PART" in
  common)
    STAGE="$WORK/kit"; mkdir -p "$STAGE"/{sdk,tools,hermes,apple/bin}
    rsync -a --exclude='/.git' --exclude='/target' "$EXACT/" "$STAGE/sdk/"
    "$STAGE/sdk/node_modules/.bin/tsc" --version >/dev/null
    printf '%s\n' "$EXACT_REF" > "$STAGE/EXACT_REF"
    for bin in exact-js-bake exact-bake; do
      found="$HOME/.cache/exact/ota-tools/$EXACT_REF/$bin"
      [[ -x "$found" ]] || found=$(find "${CARGO_TARGET_DIR:-$EXACT/target}" -maxdepth 3 -name "$bin" -type f -executable 2>/dev/null | head -n 1 || true)
      [[ -n "$found" ]] || { echo "Missing $bin in ota-tools or CARGO_TARGET_DIR" >&2; exit 1; }
      cp "$found" "$STAGE/tools/$bin"
    done
    if [[ -d "${HERMES_LEAN_SYS_DIR:-}" ]]; then cp -a "$(dirname "$HERMES_LEAN_SYS_DIR")"/* "$STAGE/hermes/" 2>/dev/null || cp -a "$HERMES_LEAN_SYS_DIR" "$STAGE/hermes/"
    elif [[ -d "$HOME/.cargo/hermes-lean-sys" ]]; then cp -a "$HOME/.cargo/hermes-lean-sys"/* "$STAGE/hermes/"; fi
    if [[ -n "${EXACT_APPLE_ROOT:-}" && -d "$EXACT_APPLE_ROOT/bin" ]]; then cp -a "$EXACT_APPLE_ROOT/bin"/* "$STAGE/apple/bin/"
    else
      curl -fsSL https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/0.29.0/apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz -o "$WORK/rcodesign.tgz"
      mkdir -p "$WORK/rcodesign" && tar --no-same-owner -xzf "$WORK/rcodesign.tgz" --strip-components=1 -C "$WORK/rcodesign"
      install -m 755 "$(find "$WORK/rcodesign" -name rcodesign -type f -print -quit)" "$STAGE/apple/bin/rcodesign"
    fi
    if [[ ! -x "$STAGE/apple/bin/xcrun" ]]; then
      cat > "$STAGE/apple/bin/xcrun" <<'XCRUN'
#!/usr/bin/env bash
set -euo pipefail
sdk="" show_path=0
while (( $# )); do case "$1" in --sdk) sdk=$2; shift 2 ;; --show-sdk-path) show_path=1; shift ;; *) shift ;; esac; done
(( show_path )) || exit 0
case "$sdk" in iphoneos*) echo "${EXACT_APPLE_ROOT}/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk" ;; macosx*) echo "${EXACT_APPLE_ROOT}/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk" ;; *) echo "${EXACT_APPLE_SDK:-}" ;; esac
XCRUN
      chmod +x "$STAGE/apple/bin/xcrun"
    fi
    if [[ ! -x "$STAGE/apple/bin/codesign" ]]; then
      cat > "$STAGE/apple/bin/codesign" <<'CODESIGN'
#!/usr/bin/env bash
set -euo pipefail
ent="" target=""
while (( $# )); do case "$1" in --entitlements) ent=$2; shift 2 ;; --sign|-s|-o|--options|--identifier) shift 2 ;; -*) shift ;; *) target=$1; shift ;; esac; done
[[ -n "$target" ]] || exit 0
if [[ -n "$ent" && -f "$ent" ]]; then exec rcodesign sign --entitlements-xml-path "$ent" "$target"; else exec rcodesign sign "$target"; fi
CODESIGN
      chmod +x "$STAGE/apple/bin/codesign"
    fi
    VERIFY_SDK="$WORK/sdk-verify"; cp -a "$STAGE/sdk" "$VERIFY_SDK"
    bun "$SCRIPT_DIR/patch-exact-sdk.mjs" "$VERIFY_SDK" --ios-base-extensions "$WORK/ios-base-extensions.json" --strict --smoke-import
    bun "$SCRIPT_DIR/patch-exact-sdk.mjs" "$VERIFY_SDK" --superbase --strict --smoke-import
    rm -rf "$VERIFY_SDK"
    (cd "$STAGE" && tar -cf - . | zstd -T0 -3 -o "$WORK/repack-kit-common.tar.zst")
    r2_upload "$WORK/repack-kit-common.tar.zst" "${VERSION_PREFIX}/repack-kit-common.tar.zst"
    [[ -d "$HOME/.cache/exact/tools" ]] || (cd "$EXACT" && bun scripts/tools.mjs keep)
    mkdir -p "$WORK/web-tools"
    [[ ! -d "$HOME/.cache/exact/tools" ]] || cp -a "$HOME/.cache/exact/tools" "$WORK/web-tools/tools"
    [[ ! -d "$HOME/.cache/exact/binaryen" ]] || cp -a "$HOME/.cache/exact/binaryen" "$WORK/web-tools/binaryen"
    (cd "$WORK/web-tools" && tar -cf - . | zstd -T0 -3 -o "$WORK/web-tools.tar.zst")
    r2_upload "$WORK/web-tools.tar.zst" "${VERSION_PREFIX}/web-tools.tar.zst"
    r2_publish_pointer_and_prune; publish_game_if_enabled web ;;

  ios)
    setup_apple_env ios
    bun "$SCRIPT_DIR/patch-exact-sdk.mjs" "$EXACT" --superbase --strict
    make_superbase_app "$WORK/template-base" ios && cd "$WORK/template-base"
    EXACT_SUPERBASE_BUILD=1 EXACT_SUPERBASE_ALL_EXTS=1 EXACT_EXPERIMENTAL=1 EXACT_UPDATE_TRUST=production EXACT_UPDATE_GENESIS=1 \
      bun exact.mjs ios --device --release --unsigned --extensions none --archive "$WORK/ios-repack-base.ipa" --json > "$WORK/ios.json"
    ! unzip -l "$WORK/ios-repack-base.ipa" | grep -q "PlugIns/" || { echo "ERROR: ios-repack-base.ipa unexpectedly contains PlugIns/ which breaks repack!" >&2; exit 1; }
    if [[ -n "$candidate_dir" ]]; then cp "$WORK/ios-repack-base.ipa" "$candidate_dir/" && cp "$WORK/template-base/base-extensions.json" "$candidate_dir/ios-base-extensions.json"; exit 0; fi
    r2_upload "$WORK/ios-repack-base.ipa" "${VERSION_PREFIX}/ios-repack-base.ipa"
    r2_upload "$WORK/template-base/base-extensions.json" "${VERSION_PREFIX}/ios-base-extensions.json"
    r2_publish_pointer_and_prune; publish_game_if_enabled ios ;;

  macos)
    setup_apple_env macos
    mkdir -p "$WORK/shim-bin" && printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/shim-bin/codesign" && chmod +x "$WORK/shim-bin/codesign"
    export PATH="$WORK/shim-bin:$PATH"
    bun "$SCRIPT_DIR/patch-exact-sdk.mjs" "$EXACT" --superbase --strict
    make_superbase_app "$WORK/template-base" macos && cd "$WORK/template-base"
    if [[ -f "$GITHUB_WORKSPACE/apps/apps/macos/modules/Updates.swift" ]]; then
      mkdir -p macos/modules && cp "$GITHUB_WORKSPACE/apps/apps/macos/modules/Updates.swift" macos/modules/Updates.swift
      bun --no-env-file "$SCRIPT_DIR/sparkle.mjs" ensure-xcframework macos/modules
    fi
    EXACT_SUPERBASE_BUILD=1 EXACT_SUPERBASE_ALL_EXTS=1 EXACT_EXPERIMENTAL=1 EXACT_UPDATE_TRUST=production EXACT_UPDATE_GENESIS=1 EXACT_IDENTITY=- bun exact.mjs mac --release --json > "$WORK/mac.json"
    cp -a "$(jq -er '.path' "$WORK/mac.json")" "$WORK/TemplateBase.app"
    [[ ! -f "$WORK/template-base/macos/modules/Updates.swift" ]] || sha256sum "$WORK/template-base/macos/modules/Updates.swift" | awk '{print $1}' > "$WORK/TemplateBase.app/Contents/Resources/sparkle-module.sha256"
    (cd "$WORK" && tar -cf - TemplateBase.app | zstd -T0 -3 -o "$WORK/macos-repack-base.tar.zst")
    r2_upload "$WORK/macos-repack-base.tar.zst" "${VERSION_PREFIX}/macos-repack-base.tar.zst"
    r2_upload "$WORK/template-base/base-extensions.json" "${VERSION_PREFIX}/macos-base-extensions.json"
    r2_publish_pointer_and_prune; publish_game_if_enabled macos ;;

  android)
    make_superbase_app "$WORK/template-base" android && cd "$WORK/template-base"
    linked=$(jq -ce '.properties.link.items.enum | select(type == "array" and length > 0)' "$EXACT/scripts/app.schema.json")
    jq --argjson linked "$linked" '.link = $linked' app.json > app-with-capabilities.json && mv app-with-capabilities.json app.json
    keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$WORK/ephemeral.p12" -storepass android -keypass android -alias android -keyalg RSA -keysize 2048 -dname "CN=TemplateBase" -validity 365 >/dev/null 2>&1
    pin=$(rust_pin)
    rustup target add --toolchain "$pin" aarch64-linux-android x86_64-linux-android >/dev/null
    EXACT_SUPERBASE_ALL_EXTS=1 EXACT_UPDATE_TRUST=production EXACT_UPDATE_GENESIS=1 EXACT_KEYSTORE="$WORK/ephemeral.p12" EXACT_KEYSTORE_PASSWORD=android EXACT_KEY_ALIAS=android EXACT_KEY_PASSWORD=android \
      bun exact.mjs android --release --split-bake --abis arm64-v8a,x86_64 --no-install --write-locks --json > "$WORK/android.json"
    android_apk=$(jq -er '.path' "$WORK/android.json")
    bash "$SCRIPT_DIR/split-android-base.sh" "$android_apk" "$WORK"
    android_compat="${android_apk%/outputs/apk/*}/rust/bake/compat.json"
    bun "$SCRIPT_DIR/repack-android.mjs" --verify-base --base "$WORK/android-repack-base.apk" --abis arm64-v8a --built-compat "$android_compat"
    bun "$SCRIPT_DIR/repack-android.mjs" --verify-base --base "$WORK/android-x86_64-repack-base.apk" --abis x86_64 --built-compat "$android_compat"
    cp "$(find "${CARGO_TARGET_DIR:-$EXACT/target}" -name "AndroidManifest.xml" -path "*merged_manifest*release*processReleaseMainManifest*" 2>/dev/null | head -n 1)" "$WORK/base-AndroidManifest.xml"
    if [[ -n "$candidate_dir" ]]; then
      cp "$WORK"/{android-repack-base.apk,android-x86_64-repack-base.apk,base-AndroidManifest.xml,android-base-compat.json,android-x86_64-base-compat.json} "$candidate_dir/"
      cp "$WORK/template-base/base-extensions.json" "$candidate_dir/android-base-extensions.json"; exit 0
    fi
    for f in android-repack-base.apk android-x86_64-repack-base.apk android-x86_64-base-compat.json android-base-compat.json base-AndroidManifest.xml; do r2_upload "$WORK/$f" "${VERSION_PREFIX}/$f"; done
    r2_upload "$WORK/template-base/base-extensions.json" "${VERSION_PREFIX}/android-base-extensions.json"
    r2_publish_pointer_and_prune; publish_game_if_enabled android ;;

  linux|windows)
    SB_DIR="$WORK/superbase-$PART"; mkdir -p "$SB_DIR/src"
    [[ ! -f "$EXACT/Cargo.lock" ]] || cp "$EXACT/Cargo.lock" "$SB_DIR/Cargo.lock"
    if [[ "$PART" == linux ]]; then
      TARGET=x86_64-unknown-linux-gnu BIN_NAME=TemplateBase-linux
      HOST_DEPS=$'exact-linux = { path = "'"$EXACT"'/host/linux" }\nexact-linux-update = { path = "'"$EXACT"'/host/linux-update" }'
      linux_sig_args() { python3 -c 'import re,sys; from pathlib import Path
s=Path(sys.argv[1]).read_text() if Path(sys.argv[1]).is_file() else ""
m=re.search(r"pub\s+fn\s+run_composed\b",s); m or sys.exit(1); i=m.end()
def skip(o,c):
 nonlocal i
 while i<len(s) and s[i].isspace(): i+=1
 if i>=len(s) or s[i]!=o: return None
 d,st=0,i+1
 while i<len(s):
  d+=(s[i]==o)-(s[i]==c); i+=1
  if d==0: return s[st:i-1]
skip("<",">"); sys.exit(0 if re.search(r"\bServices\b",skip("(",")") or "") else 1)' "$1"; }
      linux_call='exact_linux::run_composed::<AppData>(&p.plan, &p.compat, composed)'
      linux_update_call='exact_linux_update::run_composed::<AppData>(&p.plan, &p.compat, composed)'
      if linux_sig_args "$EXACT/host/linux/src/lib.rs"; then linux_call='exact_linux::run_composed::<AppData>(&p.plan, &p.compat, composed, exact_linux::Services::default())'; fi
      if linux_sig_args "$EXACT/host/linux-update/src/lib.rs"; then linux_update_call='exact_linux_update::run_composed::<AppData>(&p.plan, &p.compat, composed, exact_linux_update::Services::default())'; fi
      MAIN_BODY="fn main() { let p = PAYLOAD.get_or_init(load_payload); let composed = exact_painted::Composed { packages: exact_packages(), hatches: None }; let code = if exact_logic::exact_runner::Delivery::default().with_compat(&p.compat).store == '0' { ${linux_call} } else { ${linux_update_call} }; std::process::exit(code); }"
    else
      TARGET=x86_64-pc-windows-msvc BIN_NAME=TemplateBase-windows
      source "$SCRIPT_DIR/windows-linux.sh"; windows_linux env
      HOST_DEPS="exact-windows = { path = \"$EXACT/host/windows\" }"
      MAIN_BODY='fn main() { let p = PAYLOAD.get_or_init(load_payload); let composed = exact_painted::Composed { packages: exact_packages(), hatches: None }; let win = exact_windows::Window { width: p.window[0], height: p.window[1], min_width: p.window[2], min_height: p.window[3], keep_running: p.keep_running }; std::process::exit(exact_windows::run_baked::<AppData, false>(&p.title, win, &p.plan, &p.compat, composed, exact_windows::Services::default())); }'
    fi
    cat > "$SB_DIR/Cargo.toml" <<EOF
[workspace]
[package]
name = "exact-superbase-$PART"
version = "0.1.0"
edition = "2021"
[[bin]]
name = "$BIN_NAME"
path = "src/main.rs"
[dependencies]
ibex2-sqlite = { path = "$EXACT/vendor/ibex/crates/ibex2-sqlite" }
exact-logic = { path = "$EXACT/logic" }
$HOST_DEPS
exact-painted = { path = "$EXACT/host/painted" }
exact-js = { path = "$EXACT/js" }
EOF
    cat > "$SB_DIR/src/main.rs" <<'RUST_HEAD'
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
use std::io::{Read, Seek, SeekFrom};
use std::sync::OnceLock;
const MAGIC: &[u8; 16] = b"EXACT_REPACK_V1\0";
struct Payload { plan: Vec<u8>, compat: String, hbc: Vec<u8>, app_id: String, title: String, worker: bool, window: [f32; 4], keep_running: bool, surfaces: Vec<(String, usize)>, grants: String }
static PAYLOAD: OnceLock<Payload> = OnceLock::new();
fn read_u64(b: &[u8]) -> u64 { u64::from_le_bytes(b.try_into().expect("u64")) }
fn load_payload() -> Payload {
    let mut f = std::fs::File::open(std::env::current_exe().expect("current_exe")).expect("open executable");
    let total = f.metadata().expect("exe metadata").len();
    assert!(total >= 48, "exact repack: missing trailer");
    f.seek(SeekFrom::End(-48)).expect("seek footer");
    let mut ft = [0u8; 48]; f.read_exact(&mut ft).expect("read footer");
    assert_eq!(&ft[32..48], MAGIC, "exact repack: invalid trailer magic");
    let (pl, cl, hl, ml) = (read_u64(&ft[0..8]), read_u64(&ft[8..16]), read_u64(&ft[16..24]), read_u64(&ft[24..32]));
    assert!(total >= pl + cl + hl + ml + 48, "exact repack: truncated payload");
    f.seek(SeekFrom::Start(total - 48 - pl - cl - hl - ml)).expect("seek payload");
    let mut rd = |n: u64| { let mut v = vec![0u8; n as usize]; f.read_exact(&mut v).expect("read"); v };
    let (plan, compat, hbc, meta) = (rd(pl), String::from_utf8(rd(cl)).expect("compat utf8"), rd(hl), String::from_utf8(rd(ml)).expect("meta utf8"));
    let mut lines = meta.splitn(6, '\n');
    let app_id = lines.next().unwrap_or("app").to_owned();
    let title = lines.next().unwrap_or(&app_id).to_owned();
    let worker = lines.next().unwrap_or("0") == "1";
    let wp: Vec<&str> = lines.next().unwrap_or("1280,720,0,0,0").split(',').collect();
    let pf = |i, d| wp.get(i).and_then(|s| s.parse().ok()).unwrap_or(d);
    let (window, keep_running) = ([pf(0, 1280.0), pf(1, 720.0), pf(2, 0.0), pf(3, 0.0)], wp.get(4).copied().unwrap_or("0") == "1");
    let surfaces = lines.next().unwrap_or("").split(',').filter(|s| !s.is_empty()).filter_map(|x| { let (n, a) = x.rsplit_once(':')?; Some((n.to_owned(), a.parse().ok()?)) }).collect();
    Payload { plan, compat, hbc, app_id, title, worker, window, keep_running, surfaces, grants: lines.next().unwrap_or("").to_owned() }
}
type ExactEmbeddedData = exact_js::Placed<exact_js::Module>;
fn embedded_data() -> ExactEmbeddedData {
    let p = PAYLOAD.get().expect("payload loaded");
    let placement = if p.worker { exact_logic::exact_runner::Placement::Worker } else { exact_logic::exact_runner::Placement::Main };
    let srefs: Vec<(&str, usize)> = p.surfaces.iter().map(|(n, a)| (n.as_str(), *a)).collect();
    exact_js::Module::new(p.hbc.clone(), p.app_id.as_str(), p.grants.as_str()).with_canvas_surfaces(&srefs).placed(placement)
}
exact_logic::configured!(AppData, ExactEmbeddedData, || { ibex2_sqlite::link(); let p = PAYLOAD.get().expect("payload loaded"); exact_logic::Swappable::off(embedded_data()).named(&p.app_id) });
RUST_HEAD
    bun -e 'import {readdirSync,existsSync,readFileSync,realpathSync,writeFileSync} from "node:fs"; import {resolve} from "node:path"; const [e,p,ro,jo]=process.argv.slice(1), exts=[]; let rs="\n", ent=""; for(const n of readdirSync(resolve(e,"packages")).sort()){ const f=resolve(e,"packages",n,p,"exact.json"); if(!existsSync(f)) continue; const m=JSON.parse(readFileSync(f,"utf8")); if(!m?.sources?.rust?.[0]||!m?.class) continue; const r=realpathSync(resolve(e,"packages",n,p,m.sources.rust[0])), mod="exact_package_"+n.replace(/[^a-zA-Z0-9]/g,"_"); rs+=`#[path = ${JSON.stringify(r)}]\n#[allow(dead_code, missing_docs, unused_imports, clippy::all)]\nmod ${mod};\n`; ent+=`        exact_painted::package::Entry::of::<${mod}::${m.class}>(${JSON.stringify(n)}),\n`; exts.push(n); } writeFileSync(ro, rs+"fn exact_packages() -> Vec<exact_painted::package::Entry> {\n    vec![\n"+ent+"    ]\n}\n"); writeFileSync(jo, JSON.stringify(exts,null,2)+"\n"); console.log(`SuperBase (${p}): pre-compiling ${exts.length} native @exact/* packages (${exts.join(", ")})`);' "$EXACT" "$PART" "$SB_DIR/src/packages.rs" "$WORK/${PART}-base-extensions.json"
    cat "$SB_DIR/src/packages.rs" >> "$SB_DIR/src/main.rs"; printf '\n%s\n' "$MAIN_BODY" >> "$SB_DIR/src/main.rs"
    python3 -c 'import re,sys; from pathlib import Path; m=re.search(r"(?ms)^\[patch\.crates-io\]\n.*?(?=^\[|\Z)",Path(sys.argv[1]).read_text()); m and print("\n"+re.sub(r"path\s*=\s*\"([^\"]+)\"",lambda x:f"path = \"{sys.argv[2]}/{x.group(1)}\"",m.group(0)).strip()+"\n")' "$EXACT/Cargo.toml" "$EXACT" >> "$SB_DIR/Cargo.toml"
    cargo +"$(rust_pin)" build --release --manifest-path "$SB_DIR/Cargo.toml" --target "$TARGET" --config 'profile.release.lto="off"' --config 'profile.release.codegen-units=16'
    OUT_DIR="$WORK/${PART}-repack-base"; mkdir -p "$OUT_DIR"; ext=""; [[ "$PART" != windows ]] || ext=".exe"
    cp "${CARGO_TARGET_DIR:-$SB_DIR/target}/$TARGET/release/${BIN_NAME}${ext}" "$OUT_DIR/${BIN_NAME}${ext}"
    [[ "$PART" != linux ]] || chmod +x "$OUT_DIR/$BIN_NAME"
    cp "$WORK/${PART}-base-extensions.json" "$OUT_DIR/${PART}-base-extensions.json"
    if [[ "$PART" == windows ]]; then
      mkdir -p "$OUT_DIR/redist"
      crt_dir=$(find "${VCToolsRedistDir:?}" -type f -iname vcruntime140.dll -path '*/x64/*' -print -quit | xargs -r dirname)
      [[ -n "$crt_dir" ]] || { echo "Missing VC++ x64 redistributable DLLs" >&2; exit 1; }
      cp "$crt_dir"/*.dll "$OUT_DIR/redist/"
    fi
    (cd "$WORK" && tar -cf - "${PART}-repack-base" | zstd -T0 -3 -o "$WORK/${PART}-repack-base.tar.zst")
    r2_upload "$WORK/${PART}-repack-base.tar.zst" "${VERSION_PREFIX}/${PART}-repack-base.tar.zst"
    r2_upload "$WORK/${PART}-base-extensions.json" "${VERSION_PREFIX}/${PART}-base-extensions.json"
    r2_publish_pointer_and_prune; publish_game_if_enabled "$PART" ;;

  game-web|game-android|game-ios|game-macos|game-linux|game-windows)
    bash "$SCRIPT_DIR/game-cache.sh" publish "${PART#game-}" "$PART" ;;
  *) echo "Unknown part: $PART" >&2; exit 2 ;;
esac
