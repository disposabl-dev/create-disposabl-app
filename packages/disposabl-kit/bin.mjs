#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const kitDir = dirname(fileURLToPath(import.meta.url));
const [command, ...args] = process.argv.slice(2);

const BUN_SCRIPTS = {
  "build-canvas": "scripts/build-canvas-ui.ts",
  "build-mcp-apps": "scripts/build-mcp-apps.ts",
  changelog: "scripts/changelog.ts",
  "check-changelog": "scripts/check-changelog.ts",
  "deliver-android": "scripts/deliver-android.ts",
  "deliver-ios": "scripts/deliver-ios.ts",
  diagrams: "scripts/diagrams.ts",
  "install-one": "scripts/install-one.ts",
  "notification-extension": "scripts/notification-extension.ts",
  "plan-release": "scripts/plan-release.ts",
  platforms: "scripts/platforms.ts",
  "proof-contract": "scripts/proof-contract.ts",
  "publish-ota": "scripts/publish-ota.ts",
  seo: "scripts/seo.ts",
  "static-docs": "scripts/static-docs.ts",
  "store-version": "scripts/store-version.ts",
  "upload-native": "scripts/upload-native.ts",
};

if (!command || ["-h", "--help", "help"].includes(command)) {
  console.log(
    `Usage: disposabl-kit <command> [args...]\n\nCommands:\n  ${[...Object.keys(BUN_SCRIPTS), "canvas", "eslint-config", "macos-build"].sort().join("\n  ")}`,
  );
  process.exit(0);
}
if (command === "eslint-config") {
  console.log(join(kitDir, "eslint.config.mjs"));
  process.exit(0);
}
if (command === "canvas") {
  const child = spawn(process.execPath, [join(kitDir, "canvas/index.mjs"), ...args], {
    stdio: "inherit",
  });
  let sigtermSent = false;
  let sigintFallback = null;
  const sendSigtermOnce = () => {
    if (sigtermSent) return;
    sigtermSent = true;
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  };
  // Child already receives terminal process-group SIGINT; avoid double-killing before cleanup.
  process.on("SIGINT", () => {
    if (!sigintFallback) {
      sigintFallback = setTimeout(sendSigtermOnce, 4000);
      sigintFallback.unref?.();
    }
  });
  process.on("SIGTERM", sendSigtermOnce);
  child.on("exit", (code, signal) => {
    if (sigintFallback) clearTimeout(sigintFallback);
    process.exit(signal ? 1 : (code ?? 0));
  });
  child.on("error", (err) => {
    if (sigintFallback) clearTimeout(sigintFallback);
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
} else {
  const target =
    command === "macos-build"
      ? [process.execPath, "macos/build.mjs"]
      : BUN_SCRIPTS[command]
        ? ["bun", BUN_SCRIPTS[command]]
        : null;
  if (!target) {
    console.error(`Unknown disposabl-kit command "${command}". Run \`disposabl-kit --help\`.`);
    process.exit(1);
  }
  process.exit(
    spawnSync(target[0], [join(kitDir, target[1]), ...args], { stdio: "inherit" }).status ?? 1,
  );
}
