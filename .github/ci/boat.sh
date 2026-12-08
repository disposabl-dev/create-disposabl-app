#!/usr/bin/env bash
set -euo pipefail
upstream=https://github.com/expo/exact.git name=disposabl-dev-environment
script_dir=$(cd "$(dirname "$0")" && pwd)
export BOAT_NO_UPDATE=1

if [[ ${1:-} == prepare ]]; then
  ref=${2:?Expected an Exact commit} bun_version=${3:?Expected a Bun version}
  [[ $ref =~ ^[0-9a-f]{40}$ && $bun_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  prep_started=$SECONDS step_t0=$SECONDS
  log_step() { local now=$SECONDS; printf '==> [boat prepare +%ds] %s\n' "$((now - prep_started))" "$1"; step_t0=$now; }
  log_done() { local now=$SECONDS; printf '    done (%ds, total +%ds): %s\n' "$((now - step_t0))" "$((now - prep_started))" "$1"; }
  root="$HOME/.local/share/exact-boat" bin="$HOME/.local/bin"
  mkdir -p "$root" "$bin" "$HOME/.cache"; export BUN_INSTALL="$HOME/.local"

  log_step "Ensure Bun $bun_version and Exact SDK $ref"
  [[ "$("$bin/bun" --version 2>/dev/null || true)" == "$bun_version" ]] || curl -fsSL --retry 3 https://bun.sh/install | bash -s "bun-v$bun_version"
  [[ ! -L "$root/sdk" ]] || rm -f -- "$root/sdk"
  if [[ -d "$root/sdk/.git" ]] && ! (git -C "$root/sdk" fetch -q --depth=1 "$upstream" "$ref" && git -C "$root/sdk" checkout -q --force --detach FETCH_HEAD && git -C "$root/sdk" clean -fdq); then rm -rf -- "$root/sdk"; fi
  bash "$script_dir/checkout.sh" "$ref" "$root/sdk"; log_done "Bun + Exact checkout"

  cat > "$root/env.sh" <<'ENV'
exact_root="$HOME/.local/share/exact-boat"
export EXACT="$exact_root/sdk" CARGO_HOME="$exact_root/cargo" RUSTUP_HOME="$exact_root/rustup"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$exact_root/target}"
export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
boat_jobs=$(nproc 2>/dev/null || echo 4); (( boat_jobs > 1 )) && boat_jobs=$((boat_jobs - 1))
export CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-$boat_jobs}"; unset boat_jobs
export ANDROID_HOME="$exact_root/android" ANDROID_SDK_ROOT="$exact_root/android" JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 GRADLE_USER_HOME="$exact_root/gradle"
export EXACT_APPLE_ROOT="${EXACT_APPLE_ROOT:-$exact_root/apple}" EXACT_WINDOWS_ROOT="${EXACT_WINDOWS_ROOT:-$exact_root/windows}" RUNNER_TEMP="${RUNNER_TEMP:-$exact_root/tmp}"
exact_boat_path="$HOME/.local/bin:$CARGO_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools"
if [ -r "$EXACT_APPLE_ROOT/swift-sdk.json" ]; then
  export EXACT_APPLE_SDK="$EXACT_APPLE_ROOT" EXACT_APPLE_LLVM_BIN=/usr/lib/llvm-23/bin APPIMAGE_EXTRACT_AND_RUN=1
  exact_boat_path="$exact_boat_path:$EXACT_APPLE_ROOT/bin:$EXACT_APPLE_ROOT/swift/usr/bin:$EXACT_APPLE_LLVM_BIN"
fi
case "$PATH" in "$exact_boat_path"|"$exact_boat_path":*) ;; *) export PATH="$exact_boat_path:$PATH" ;; esac
export CHROME=/usr/bin/google-chrome XDG_CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache/exact-boat}"
[ -d /opt/disposabl-devices/ms-playwright ] && export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-/opt/disposabl-devices/ms-playwright}" || true
mkdir -p "$HOME/.cache" "$XDG_CACHE_HOME" "$RUNNER_TEMP"; ln -sfnT "$exact_root/cache" "$HOME/.cache/exact"
ENV
  login_hook='[ ! -r "$HOME/.local/share/exact-boat/env.sh" ] || . "$HOME/.local/share/exact-boat/env.sh"'
  for p in "$HOME/.profile" "$HOME/.bashrc"; do grep -Fqx "$login_hook" "$p" || printf '\n%s\n' "$login_hook" >> "$p"; done
  mkdir -p "$root/cache" "$root/cargo/bin"; export PATH="$HOME/.cargo/bin:/usr/local/cargo/bin:$PATH"
  if [[ ! -x "$root/cargo/bin/rustup" ]]; then
    command -v rustup >/dev/null 2>&1 || curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
    install -m 755 "$(command -v rustup)" "$root/cargo/bin/rustup"
  fi
  for tool in cargo rustc rustdoc rustfmt cargo-fmt cargo-clippy clippy-driver; do ln -f "$root/cargo/bin/rustup" "$root/cargo/bin/$tool"; done
  source "$root/env.sh"
  cat > "$bin/exact" <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
source "$HOME/.local/share/exact-boat/env.sh"
case "${1:-}" in
  windows) [[ -f exact.mjs ]] || { echo 'Run this command from an Exact app directory.' >&2; exit 1; }; exec bash "$HOME/.local/share/exact-boat/native.sh" build windows ;;
  ios|mac)
    [[ -f exact.mjs ]] || { echo 'Run this command from an Exact app directory.' >&2; exit 1; }
    if [[ $(findmnt -n -o SOURCE -T "$HOME") == ascii-lazyfs ]]; then
      echo 'Boat is restoring the compiler cache before this build.' >&2; deadline=$((SECONDS + 900))
      while [[ $(findmnt -n -o SOURCE -T "$HOME") == ascii-lazyfs ]]; do (( SECONDS < deadline )) || { echo 'Boat restore timed out. Check the sandbox with boat info.' >&2; exit 1; }; sleep 2; done
    fi
    [[ $1 != mac ]] || export EXACT_IDENTITY="${EXACT_IDENTITY:--}"; exec bun exact.mjs "$@" ;;
  *) exec bun "$EXACT/scripts/exact.mjs" "$@" ;;
esac
CLI
  chmod +x "$bin/exact"; cd "$EXACT"
  [[ "$(cat "$root/prepared" 2>/dev/null || true)" == "$ref" ]] || rm -rf "$CARGO_TARGET_DIR" "$CARGO_HOME/registry/src" "$CARGO_HOME/git/checkouts" 2>/dev/null || true
  log_step "exact setup --platform web"; exact setup --platform web; log_done "exact setup --platform web"
  log_step "prepare-android"; bash "$0" prepare-android; log_done "prepare-android"
  install -m 755 "$0" "$root/boat-smoke.sh"
  for file in native.sh apple-linux.sh apple-linux-compat.py swift-6-release.asc windows-linux.sh app-icon-gen.mjs build-windows-release.mjs windows-custom-base.mjs game-cache.sh; do install -m 644 "$script_dir/$file" "$root/$file"; done
  chmod +x "$root/game-cache.sh"

  if [[ ${BOAT_INCLUDE_CROSS_SDKS:-0} == 1 ]]; then
    log_step "prepare Apple & Windows cross-SDKs"
    for platform in ios macos; do bash "$root/native.sh" prepare "$platform"; done
    bash "$0" register-apple; source "$root/env.sh"
    test -x "$EXACT_APPLE_LLVM_BIN/llvm-otool" || { echo 'Apple cross-build setup did not provide llvm-otool.' >&2; exit 1; }
    bash "$root/native.sh" prepare windows; log_done "Apple & Windows cross-SDKs"
  else rm -rf "$root/apple" "$root/windows" 2>/dev/null || true; fi

  restore_r2_game_cache() (
    local game_plat=$1 expected_ref=$2 sh; sh=$(mktemp -d "${RUNNER_TEMP:-/tmp}/boat-r2-game.XXXXXX"); trap 'rm -rf -- "$sh"' EXIT
    EXACT_REF="$expected_ref" GAME_CACHE_DEST_HOME="$sh" CARGO_TARGET_DIR="$sh/.cache/exact-native/cargo" bash "$root/game-cache.sh" restore "$game_plat" || exit 1
    [[ -d "$sh/.cache/exact-native/cargo" ]] || exit 1
    mkdir -p "$CARGO_HOME"/{registry,git,bin} "$CARGO_TARGET_DIR"
    for d in registry git; do [[ ! -d "$sh/.cargo/$d" ]] || cp -a "$sh/.cargo/$d/." "$CARGO_HOME/$d/" 2>/dev/null || true; done
    [[ ! -x "$sh/.cargo/bin/wasm-bindgen" ]] || cp -p "$sh/.cargo/bin/wasm-bindgen" "$CARGO_HOME/bin/wasm-bindgen"
    cp -a "$sh/.cache/exact-native/cargo/." "$CARGO_TARGET_DIR/" 2>/dev/null || true
    if [[ "$game_plat" == android && -d "$sh/.gradle" ]]; then mkdir -p "$GRADLE_USER_HOME" && cp -a "$sh/.gradle/." "$GRADLE_USER_HOME/" 2>/dev/null || true; fi
  )

  if [[ ! -d "$CARGO_HOME/registry" || ! -x "$CARGO_HOME/bin/wasm-bindgen" ]]; then
    log_step "hydrate Cargo registry & wasm-bindgen from R2 game-web"
    EXACT_REF="$ref" GAME_CACHE_DEST_HOME="$HOME" bash "$root/game-cache.sh" restore web || true
    [[ -d "$HOME/.cargo/registry" && ! -d "$CARGO_HOME/registry" ]] && cp -a "$HOME/.cargo/registry" "$CARGO_HOME/registry" 2>/dev/null || true
    [[ -x "$HOME/.cargo/bin/wasm-bindgen" && ! -x "$CARGO_HOME/bin/wasm-bindgen" ]] && cp -p "$HOME/.cargo/bin/wasm-bindgen" "$CARGO_HOME/bin/wasm-bindgen" 2>/dev/null || true
    rm -rf "$HOME/.cache/exact-native" "$HOME/.cargo"/{registry,git} 2>/dev/null || true
    log_done "hydrate from R2 game-web"
  fi
  if (( $(nproc) > 4 )); then
    game_plats=(web android); [[ ${BOAT_INCLUDE_CROSS_SDKS:-0} != 1 ]] || game_plats=(web android ios macos)
    for game_plat in "${game_plats[@]}"; do
      log_step "game-cache $game_plat"
      if restore_r2_game_cache "$game_plat" "$ref"; then bash "$root/game-cache.sh" toolchains "$game_plat"; log_done "game-cache restored from R2 ($game_plat)"
      else bash "$root/game-cache.sh" warm "$game_plat"; [[ "$game_plat" != android ]] || (cd "$EXACT/host/android" && ./gradlew --stop) || true; log_done "game-cache warm $game_plat"; fi
    done
    printf '%s\n' "$ref" > "$root/game-warmed"
  else log_step "prepare game toolchains"; bash "$root/game-cache.sh" toolchains web; rm -f "$root/game-warmed"; log_done "prepare game toolchains"; fi
  rm -rf "$RUNNER_TEMP"/{exact-game-seed.*,game-cache-*,wasm-bindgen.*,boat-r2-game.*} "$HOME/.cache/exact-native" "$CARGO_HOME/registry/src" "$CARGO_HOME/git/checkouts" "$GRADLE_USER_HOME"/{daemon,caches/build-cache-1,caches/journal-*,caches/transforms-*} "$EXACT_WINDOWS_ROOT/wineprefix" 2>/dev/null || true
  [[ ${BOAT_KEEP_TARGET:-0} == 1 ]] || rm -rf "$CARGO_TARGET_DIR" 2>/dev/null || true
  if [[ ${BOAT_INCLUDE_CROSS_SDKS:-0} != 1 ]]; then rm -rf "$root/apple" "$root/windows" 2>/dev/null || true
  elif [[ -x /opt/disposabl-devices/bin/xtool && -e "$EXACT_APPLE_ROOT/bin/xtool" && ! -L "$EXACT_APPLE_ROOT/bin/xtool" ]]; then ln -sfn /opt/disposabl-devices/bin/xtool "$EXACT_APPLE_ROOT/bin/xtool"; fi
  [[ ! -d "$RUSTUP_HOME/toolchains" ]] || sudo -n rm -rf /usr/local/rustup /usr/local/cargo 2>/dev/null || true
  log_step "Ensure ffmpeg, @disposabl/cli, and OpenAI Capture (Cirro) plugin"
  command -v ffmpeg >/dev/null 2>&1 || { sudo -n apt-get -qq -o Acquire::Retries=3 update >/dev/null 2>&1 || true; sudo -n DEBIAN_FRONTEND=noninteractive apt-get -qq -o Acquire::Retries=3 install -y --no-install-recommends ffmpeg >/dev/null 2>&1 || true; }
  ! command -v npm >/dev/null 2>&1 || { mkdir -p "$root/cli"; npm install --no-audit --no-fund --prefix "$root/cli" @disposabl/cli@latest >/dev/null 2>&1 || echo "::warning::@disposabl/cli preinstall skipped" >&2; }
  if command -v codex >/dev/null 2>&1 && [[ ! -d "$HOME/.codex/plugins/cache/openai-curated-remote/capture" ]]; then codex plugin add capture@openai-curated-remote || echo "::warning::codex plugin add capture@openai-curated-remote skipped" >&2; fi
  log_done "ffmpeg + @disposabl/cli + Capture (Cirro) plugin"
  sudo -n apt-get clean >/dev/null 2>&1 || true; sudo -n rm -rf /var/lib/apt/lists/* 2>/dev/null || true
  sudo -n swapoff /swapfile 2>/dev/null || true; sudo -n rm -f /swapfile 2>/dev/null || true
  printf '%s\n' "$ref" > "$root/prepared"
  printf '==> Boat snapshot disk summary (total prepare %ds, CARGO_BUILD_JOBS=%s):\n' "$((SECONDS - prep_started))" "${CARGO_BUILD_JOBS:-unset}"
  df -h "$HOME" || true; du -sh "$root"/* 2>/dev/null || true; exit
fi

if [[ ${1:-} == register-apple ]]; then
  source "$HOME/.local/share/exact-boat/env.sh"; cd "$EXACT_APPLE_ROOT"
  jq -n --slurpfile ios ios/swift-sdk.json --slurpfile macos macos/swift-sdk.json '
    def targets($sdk; $dir): $sdk.targetTriples | map_values(.sdkRootPath |= ($dir+"/"+.) | .swiftResourcesPath |= ($dir+"/"+.) | .toolsetPaths |= map($dir+"/"+.));
    {schemaVersion:"4.0",targetTriples:(targets($ios[0];"ios")+targets($macos[0];"macos"))}' > swift-sdk.json.tmp
  ln -sfnT ios/toolset toolset && mv swift-sdk.json.tmp swift-sdk.json
  swift_sdks="${XDG_CONFIG_HOME:+$XDG_CONFIG_HOME/swiftpm}"; swift_sdks="${swift_sdks:-$HOME/.swiftpm}/swift-sdks"
  mkdir -p "$swift_sdks" && ln -sfnT "$EXACT_APPLE_ROOT" "$swift_sdks/darwin.artifactbundle"
  cat > "$EXACT_APPLE_ROOT/bin/codesign" <<'CODESIGN'
#!/usr/bin/env bash
exec bun --no-env-file -e '
  const { spawnSync } = await import("node:child_process"), argv = process.argv.slice(1);
  if (argv.length === 3 && argv[0] === "--verify" && argv[1] === "--strict") {
    const v = process.env.EXACT_APPLE_CODESIGN ?? "rcodesign", r = spawnSync(v, ["verify", argv[2]], { encoding: "utf8" });
    if (r.error) throw r.error; if (r.status === 0) process.exit(0);
    if (r.status === 1 && ["CMS error: missing further values (at position 0)", "no cryptographic signature present"].includes(r.stdout.trim())) {
      const info = spawnSync(v, ["print-signature-info", "--config-file", "/dev/null", argv[2]], { encoding: "utf8" });
      if (info.status === 0 && /^\s*flags: CodeSignatureFlags\([^\n)]*\bADHOC\b[^\n)]*\)$/m.test(info.stdout) && /^\s*cms: null$/m.test(info.stdout)) process.exit(0);
    }
    process.stderr.write(`${r.stdout}${r.stderr}`); process.exit(r.status ?? 1);
  }
  const { appleCommand } = await import(`${process.env.EXACT}/host/apple/toolchain.mjs`);
  const [cmd, args, opts] = appleCommand("codesign", argv, { stdio: "inherit" });
  if (cmd === "codesign") throw new Error("Unsupported Boat codesign arguments");
  const r = spawnSync(cmd, args, opts); if (r.error) throw r.error; process.exit(r.status ?? 1);
' -- "$@"
CODESIGN
  chmod 755 "$EXACT_APPLE_ROOT/bin/codesign"; exit
fi

if [[ ${1:-} == prepare-android ]]; then
  source "$HOME/.local/share/exact-boat/env.sh"; mkdir -p "$GRADLE_USER_HOME"
  cpus=$(nproc 2>/dev/null || echo 4) gw=2 gx=3g; (( cpus < 8 )) || { gw=4; gx=4g; }
  printf 'org.gradle.jvmargs=-Xmx%s -Dfile.encoding=UTF-8\norg.gradle.workers.max=%s\n' "$gx" "$gw" > "$GRADLE_USER_HOME/gradle.properties"
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
  [[ -x "$JAVA_HOME/bin/java" ]] || { sudo -n apt-get -q -o Acquire::Retries=3 update && sudo -n apt-get -qy -o Acquire::Retries=3 install --no-install-recommends openjdk-21-jdk-headless; }
  dev_sdk=/opt/disposabl-devices/android/sdk
  if [[ -d "$dev_sdk" ]]; then
    mkdir -p "$ANDROID_HOME"/{ndk,platforms,cmdline-tools}
    for sub in ndk/27.3.13750724 platforms/android-37.2 platform-tools build-tools cmdline-tools/latest; do
      if [[ -d "$dev_sdk/$sub" && ! -L "$dev_sdk/$sub" ]]; then rm -rf -- "$ANDROID_HOME/$sub" && ln -sfnT "$dev_sdk/$sub" "$ANDROID_HOME/$sub"; fi
    done
  fi
  tools="$ANDROID_HOME/cmdline-tools/latest"
  if [[ ! -x "$tools/bin/sdkmanager" ]]; then
    mkdir -p "$(dirname "$tools")"
    curl -fsSL --retry 3 https://dl.google.com/android/repository/commandlinetools-linux-16111833_latest.zip -o "$work/android.zip"
    printf '%s  %s\n' e025545c62a8e64c7559119566a569fb1dec5f60 "$work/android.zip" | sha1sum -c -
    unzip -q "$work/android.zip" -d "$work" && rm -rf -- "$tools" && mv "$work/cmdline-tools" "$tools"
  fi
  sdk="$tools/bin/sdkmanager"
  if [[ ! -x "$ANDROID_HOME/platform-tools/adb" || ! -d "$ANDROID_HOME/platforms/android-37.2" || ! -d "$ANDROID_HOME/ndk/27.3.13750724" ]]; then
    (set +o pipefail; yes | "$sdk" --sdk_root="$ANDROID_HOME" --licenses >/dev/null)
    "$sdk" --sdk_root="$ANDROID_HOME" 'platform-tools' 'platforms;android-37.2' 'ndk;27.3.13750724'
  fi
  bash "$script_dir/android-tools.sh" path >/dev/null 2>&1 || bash "$script_dir/android-tools.sh" install
  cd "$EXACT" && rustup target add aarch64-linux-android x86_64-linux-android
  cargo run --locked --manifest-path vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml -- --target aarch64-linux-android --target x86_64-linux-android; exit
fi

if [[ ${1:-} == smoke ]]; then
  test "$(nproc)" -eq "${BOAT_EXPECTED_CPUS:-8}"
  awk -v min="${BOAT_EXPECTED_MEM_MIN_KB:-14000000}" -v max="${BOAT_EXPECTED_MEM_MAX_KB:-18000000}" '/MemTotal/ {exit !($2 >= min && $2 <= max)}' /proc/meminfo
  source "$HOME/.local/share/exact-boat/env.sh"; test "$(git -C "$EXACT" rev-parse HEAD)" = "$2"
  forbidden=("$HOME/.netrc" "$HOME/.git-credentials" "$HOME/.config/gh/hosts.yml" "$HOME/.claude/.credentials.json" "$HOME/.local/share/x86sim/runtimes")
  [[ ${BOAT_ALLOW_CODEX_AUTH:-0} == 1 ]] || forbidden+=("$HOME/.codex/auth.json")
  for path in "${forbidden[@]}"; do [[ ! -e $path ]] || { echo "Unexpected snapshot path: $path" >&2; exit 1; }; done
  if [[ -f /opt/disposabl-devices/versions.txt ]]; then
    { test -x /opt/disposabl-devices/bin/disposabl-device || test -x "$HOME/.local/bin/disposabl-device"; }
    test -x /opt/disposabl-devices/android/sdk/emulator/emulator && test -s /opt/disposabl-devices/android/sdk/system-images/android-37.0/google_apis/x86_64/system.img
    test -s /opt/disposabl-devices/android/avd/disposabl_android.avd/snapshots/default_boot/ram-parts/part-0000
    for a in ios-pool1-seed.sqsh ios-pool2-seed.sqsh ios-duo1-seed.sqsh ios-duo2-seed.sqsh ios-duo-seed.sqsh darling.sqsh seed.sqsh runtime-parts/part-0000 duo-runtime-parts/part-0000; do test -s "/opt/disposabl-devices/$a"; done
  fi
  fixture=$(mktemp -d); trap 'rm -rf "$fixture"' EXIT
  exact new "$fixture/app" --with ios,mac,android,windows --name BoatSmoke --bundle-id dev.boat.exact.smoke
  cd "$fixture/app"; mkdir -p assets; cp "$EXACT/apps/spark/assets/icon.png" assets/icon.png
  jq '.icons=[{src:"assets/icon.png",type:"image/png",sizes:"1024x1024"}] | .deploy.store.ios="0" | .deploy.store.macos="0"' app.json > "$fixture/manifest" && mv "$fixture/manifest" app.json
  if [[ ${3:-} == android || ${3:-} == all ]]; then
    test ! -e "$ANDROID_HOME/emulator" && test ! -e "$ANDROID_HOME/system-images"
    export ANDROID_USER_HOME="$fixture/android-home"
    time bun exact.mjs android --no-install --json > android.json
    apk=$(jq -er '.path | select(endswith(".apk"))' android.json); test -s "$apk" && unzip -tq "$apk"
    (cd "$EXACT/host/android" && ./gradlew --stop)
  fi
  export RUNNER_TEMP="$fixture/runner"; mkdir -p "$RUNNER_TEMP"
  if [[ (${3:-} == ios || ${3:-} == all) && -r "${EXACT_APPLE_SDK:-}/ios/swift-sdk.json" ]]; then
    time bun exact.mjs ios --device --release --unsigned --archive "$fixture/app.ipa" --json > "$fixture/ios.json"
    unzip -tq "$fixture/app.ipa" >/dev/null && unzip -q "$fixture/app.ipa" 'Payload/*' -d "$fixture/ios"
    bundles=("$fixture"/ios/Payload/*.app); [[ ${#bundles[@]} == 1 && -d "${bundles[0]}" ]]
    source "$script_dir/apple-linux.sh"; apple_verify_bundle "${bundles[0]}" ios "$fixture"
  fi
  if [[ ${3:-} == desktop || ${3:-} == all ]]; then
    if [[ -r "${EXACT_APPLE_SDK:-}/macos/swift-sdk.json" ]]; then
      source "$script_dir/apple-linux.sh"; time EXACT_IDENTITY=- bun exact.mjs mac --release --json > "$fixture/mac.json"
      bundle=$(jq -er '.path | select(endswith(".app"))' "$fixture/mac.json"); test -d "$bundle" && apple_verify_bundle "$bundle" macos "$fixture"
    fi
    [[ ! -x "${EXACT_WINDOWS_ROOT:-}/bin/fxc.exe" || ! -d "${EXACT_WINDOWS_ROOT:-}/xwin/sdk" ]] || time bash "$script_dir/native.sh" build windows
    time bun exact.mjs web-build --out dist && test -s dist/shell.html
  fi
  exit
fi

[[ -z ${BOAT_API_KEY:-} ]] || printf '%s\n' "$BOAT_API_KEY" | boat login --key-stdin
ref=${EXACT_REF:-$(git ls-remote "$upstream" HEAD | cut -f1)} bun_version=${BUN_VERSION:-1.4.5} machine_type=${BOAT_MACHINE_TYPE:-large}
case "$machine_type" in
  default) expected_cpus=4 expected_mem_min=7000000 expected_mem_max=9000000 ;;
  large)   expected_cpus=8 expected_mem_min=14000000 expected_mem_max=18000000 ;;
  xlarge)  expected_cpus=16 expected_mem_min=28000000 expected_mem_max=36000000 ;;
  *) echo "Unsupported BOAT_MACHINE_TYPE: $machine_type" >&2; exit 2 ;;
esac
source "$script_dir/boat-exec.sh"; work=$(mktemp -d) producer="" sandbox=""
cleanup() { local id; for id in "$sandbox" "$producer"; do [[ -z "$id" ]] || boat delete --yes "$id" >&2 || true; done; rm -rf -- "$work"; }
trap cleanup EXIT

launch() {
  local target=$1 phase=$2 status=0 id; shift 2
  "$@" >"$work/$phase.jsonl" || status=$?
  id=$(jq -rs '[.[] | (.id // .sandbox.id // empty) | select(startswith("bx_"))] | first // empty' "$work/$phase.jsonl")
  printf -v "$target" '%s' "$id"; jq -c '{event,state,code,error,status} | with_entries(select(.value != null))' "$work/$phase.jsonl" >&2
  (( status == 0 )) && [[ -n "$id" ]]
}
wait_for() {
  local id=$1 pred=$2 deadline=$((SECONDS + 900)) state
  while (( SECONDS < deadline )); do
    state=$(boat info "$id" --json)
    jq -e "$pred" <<< "$state" >/dev/null && return 0
    jq -e '.sandbox | .state == "error" or .stop.status == "failed"' <<< "$state" >/dev/null && break; sleep 2
  done
  echo "Boat did not reach $pred on $id" >&2; return 1
}
smoke() {
  boat_durable_exec "$1" 5400 bash -lc '
    set -e; root="$HOME/.local/share/exact-boat"; source "$root/env.sh"
    test "$EXACT" = "$root/sdk" && test "$ANDROID_HOME" = "$root/android" && test "$RUSTUP_HOME" = "$root/rustup" && test "$(cat "$root/prepared")" = "$1" && test -x "$CARGO_HOME/bin/wasm-bindgen"
    if [[ ${BOAT_INCLUDE_CROSS_SDKS:-0} == 1 ]]; then
      test "$(command -v xcrun)" = "$EXACT_APPLE_ROOT/bin/xcrun" && test -r "$EXACT_APPLE_SDK/ios/swift-sdk.json" && test -r "$EXACT_APPLE_SDK/macos/swift-sdk.json"
      test -x "$EXACT_WINDOWS_ROOT/bin/fxc.exe" && test -d "$EXACT_WINDOWS_ROOT/xwin/sdk" || { echo "The restored Boat image is missing the Windows cross-SDK." >&2; exit 1; }
    fi
    exec env BOAT_EXPECTED_CPUS="$2" BOAT_EXPECTED_MEM_MIN_KB="$3" BOAT_EXPECTED_MEM_MAX_KB="$4" BOAT_ALLOW_CODEX_AUTH="$6" bash "$root/boat-smoke.sh" smoke "$1" "$5"
  ' boat-smoke "$ref" "$expected_cpus" "$expected_mem_min" "$expected_mem_max" "$2" "$allow_codex_auth"
}
measure() {
  local phase=$1 started=$2 shell_elapsed=$((SECONDS - $2)) build_started status=0
  local check='set -e; test "$(cat "$HOME/.local/share/exact-boat/prepared")" = "$1"; exact --help >/dev/null; ! command -v xtool >/dev/null 2>&1 || xtool --version'
  if ! boat exec --timeout 180 "$sandbox" -- bash -lc "$check" boat-ready "$ref"; then
    printf '%s: shell %ss. Exact and xTool did not answer in %ss from request. Retrying after hydration.\n' "$phase" "$shell_elapsed" "$((SECONDS - started))" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
    wait_for "$sandbox" '.sandbox.hydrated == true'; boat exec --timeout 30 "$sandbox" -- bash -lc "$check" boat-ready "$ref"
  fi
  printf '%s: shell %ss, Exact and xTool %ss from request (target: 10–30s)\n' "$phase" "$shell_elapsed" "$((SECONDS - started))" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  wait_for "$sandbox" '.sandbox.hydrated == true'; printf '%s: filesystem hydrated in %ss from request\n' "$phase" "$((SECONDS - started))"
  for platform in android ios; do build_started=$SECONDS
    if smoke "$sandbox" "$platform"; then printf '%s: %s artifact verified in %ss build time, %ss from request\n' "$phase" "$platform" "$((SECONDS - build_started))" "$((SECONDS - started))" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
    else status=1; fi
  done; return "$status"
}
vm_boot_id() { boat exec "$1" --json -- cat /proc/sys/kernel/random/boot_id | jq -er '.stdout | rtrimstr("\n") | select(test("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"))'; }
common_files=(); for file in boat.sh checkout.sh android-tools.sh native.sh apple-linux.sh apple-linux-compat.py swift-6-release.asc windows-linux.sh app-icon-gen.mjs build-windows-release.mjs windows-custom-base.mjs game-cache.sh; do common_files+=(--file "/tmp/$file=$script_dir/$file"); done
boat_env=${BOAT_ENVIRONMENT:-disposabl-exact-production}; [[ ${BOAT_NO_ENV:-0} != 1 ]] || boat_env=""
env_args=(--no-env) allow_codex_auth=0; [[ -z "$boat_env" ]] || { env_args=(--environment "$boat_env"); allow_codex_auth=1; }
source_args=(); [[ ${BOAT_FRESH:-0} == 1 ]] || ! boat snapshots --limit 1 --json | jq -e --arg name "$name" 'any(.named[]; .name == $name and .status == "ready")' >/dev/null || source_args=(--from "$name")
launch producer prepare boat new --type "$machine_type" "${env_args[@]}" --ttl 10800 --name "$name-builder" --json "${source_args[@]}" "${common_files[@]}"
if ! wait_for "$producer" '.sandbox.hydrated == true'; then
  (( ${#source_args[@]} > 0 )) || exit 1
  echo "::warning::Warm Boat snapshot '$name' failed to hydrate on $producer; deleting and retrying from a clean VM." >&2
  boat delete --yes "$producer" >/dev/null 2>&1 || true; producer=""
  launch producer prepare-fresh boat new --type "$machine_type" "${env_args[@]}" --ttl 10800 --name "$name-builder" --json "${common_files[@]}"
  wait_for "$producer" '.sandbox.hydrated == true'
fi
[[ -z "$boat_env" ]] || boat info "$producer" --json | jq -e --arg env "$boat_env" '.sandbox.environment == $env' >/dev/null || {
  echo "Boat builder $producer did not keep environment=$boat_env:" >&2; boat info "$producer" --json | jq -c '.sandbox | {id,environment,holdsCreatorLogins,state}' >&2 || true; exit 1
}
boat_durable_exec "$producer" 7200 env BOAT_EXPECTED_CPUS="$expected_cpus" BOAT_EXPECTED_MEM_MIN_KB="$expected_mem_min" BOAT_EXPECTED_MEM_MAX_KB="$expected_mem_max" bash /tmp/boat.sh prepare "$ref" "$bun_version"
boat stop "$producer"
stop_pred='.sandbox.state == "stopped" and .sandbox.stop.status == "completed"'
[[ -n "$boat_env" ]] || stop_pred="$stop_pred and .sandbox.holdsCreatorLogins == false"
wait_for "$producer" "$stop_pred"

promote() {
  boat snapshot "$producer" "$name"
  boat snapshots --limit 1 --json | jq -e --arg name "$name" --arg id "$producer" 'any(.named[]; .name == $name and .sourceSandboxId == $id and .status == "ready")' >/dev/null
  printf 'Qualified the private %s snapshot from Exact %s on %s vCPU.\n' "$name" "$ref" "$expected_cpus" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
}
started=$SECONDS
if [[ ${BOAT_BENCHMARK:-0} == 1 ]]; then
  launch sandbox start boat fork --wait "${env_args[@]}" --type "$machine_type" --ttl 7200 --json "$producer"
  boot_id=$(vm_boot_id "$sandbox"); measure "Cold start" "$started"; smoke "$sandbox" desktop
  [[ ${BOAT_PROMOTE:-0} != 1 ]] || promote
  boat stop "$sandbox"; wait_for "$sandbox" '.sandbox.state == "stopped" and .sandbox.stop.status == "completed"'
  echo 'Waiting 605s past Boat’s retained-VM resume window.'
  release_after=$((SECONDS + 605)); until (( SECONDS >= release_after )); do sleep 5; done
  started=$SECONDS; boat resume "$sandbox" "${env_args[@]}" --type "$machine_type" --ttl 7200 --json
  [[ "$(vm_boot_id "$sandbox")" != "$boot_id" ]] || { echo 'Boat reused the same VM boot.' >&2; exit 1; }
  measure "Cold resume" "$started"
else
  launch sandbox qualify boat fork --wait "${env_args[@]}" --no-snapshots --type "$machine_type" --ttl 7200 --json "$producer"
  wait_for "$sandbox" '.sandbox.hydrated == true'; smoke "$sandbox" all; promote
fi
