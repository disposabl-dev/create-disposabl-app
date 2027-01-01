import { httpActionGeneric, type AppDefinition, type ComponentDefinition } from "convex/server";
import { analyticsEnv } from "../analytics/config";
import { authEnv, installAuth } from "../auth/install";
import { authTables } from "../auth/schema";
import { feedbackEnv, feedbackTables } from "../feedback";
import { fileEnv } from "../files/schema";
import { notificationTables, pushEnv } from "../notifications/schema";
import { paymentEnv } from "../payments/config";

export const disposablEnv = {
  ...fileEnv,
  ...authEnv,
  ...feedbackEnv,
  ...paymentEnv,
  ...pushEnv,
  ...analyticsEnv,
};
export const disposablTables = { ...authTables, ...feedbackTables, ...notificationTables };

export type DisposablComponents = {
  auth?: Parameters<typeof installAuth>[1];
  mcp?: ComponentDefinition;
  stateMachines?: ComponentDefinition;
  staticHosting?: ComponentDefinition;
  files?: ComponentDefinition<any, any>;
  posthog?: ComponentDefinition<any, any>;
};

export function installDisposabl<Env extends typeof authEnv & typeof fileEnv>(
  app: AppDefinition<Env>,
  components: DisposablComponents,
  options?: { macosUpdates?: boolean; otaUpdates?: boolean },
) {
  if (components.auth) installAuth(app, components.auth);
  if (components.mcp) app.use(components.mcp);
  if (components.stateMachines) app.use(components.stateMachines);
  if (components.staticHosting) {
    app.use(components.staticHosting);
    if (options?.macosUpdates !== false)
      app.use(components.staticHosting, { name: "macosHosting", httpPrefix: "/updates/macos/" });
    if (options?.otaUpdates !== false)
      app.use(components.staticHosting, { name: "otaHosting", httpPrefix: "/ota/" });
  }
  if (components.files) {
    const keys = Object.keys(fileEnv) as (keyof typeof fileEnv)[];
    app.use(components.files, { env: Object.fromEntries(keys.map((key) => [key, app.env[key]])) });
  }
  if (components.posthog) {
    const envRecord = app.env as Record<string, unknown>;
    const keys = Object.keys(analyticsEnv).filter((key) => key in envRecord);
    app.use(components.posthog, {
      env: Object.fromEntries(keys.map((key) => [key, envRecord[key]])),
    });
  }
  return app;
}

export type CliInstallConfig = { name: string; packageName: string; bin: string; private: boolean };

const PACKAGE_NAME_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const BIN_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;
const shQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const envPrefix = (bin: string) =>
  bin
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

export function renderInstallScript(config: CliInstallConfig): string {
  if (!PACKAGE_NAME_RE.test(config.packageName))
    throw new Error(`Invalid CLI package name: ${config.packageName}`);
  if (!BIN_NAME_RE.test(config.bin)) throw new Error(`Invalid CLI bin name: ${config.bin}`);
  const prefix = envPrefix(config.bin);
  const privateNote = config.private
    ? "# Note: packages/cli is currently marked private. Publish it to npm to install publicly.\n"
    : "";
  return `#!/bin/sh
# Install the ${config.name} CLI (${config.packageName}).
# Usage: curl -fsSL <origin>/install.sh | sh
${privateNote}set -eu
APP_NAME=${shQuote(config.name)}; PACKAGE=${shQuote(config.packageName)}; BIN=${shQuote(config.bin)}
VERSION="\${${prefix}_VERSION:-\${VERSION:-latest}}"; NO_MODIFY_PATH="\${${prefix}_NO_MODIFY_PATH:-\${NO_MODIFY_PATH:-}}"
case "$VERSION" in ""|*[!A-Za-z0-9._+-]*) echo "Invalid version: $VERSION" >&2; exit 1 ;; esac
SPEC="\${PACKAGE}@\${VERSION}"; BIN_DIR=""
install_with_bun() { echo "Installing $APP_NAME CLI ($SPEC) with Bun..."; "$1" add -g "$SPEC"; BIN_DIR="\${BUN_INSTALL:-$HOME/.bun}/bin"; }
if command -v bun >/dev/null 2>&1; then install_with_bun "$(command -v bun)"
elif command -v npm >/dev/null 2>&1; then echo "Installing $APP_NAME CLI ($SPEC) with npm..."; npm install -g "$SPEC"
elif command -v pnpm >/dev/null 2>&1; then echo "Installing $APP_NAME CLI ($SPEC) with pnpm..."; pnpm add -g "$SPEC"
else
  command -v curl >/dev/null 2>&1 || { echo "Error: Bun, npm, pnpm, or curl is required to install $APP_NAME CLI." >&2; exit 1; }
  echo "No JavaScript package manager found. Installing Bun first..."
  if [ -n "$NO_MODIFY_PATH" ]; then curl -fsSL https://bun.com/install | BUN_NO_MODIFY_PATH=1 bash; else curl -fsSL https://bun.com/install | bash; fi
  BUN_BIN="\${BUN_INSTALL:-$HOME/.bun}/bin/bun"
  [ -x "$BUN_BIN" ] || { echo "Error: Bun installation did not provide $BUN_BIN." >&2; exit 1; }
  install_with_bun "$BUN_BIN"
fi
INSTALLED_BIN="$(command -v "$BIN" 2>/dev/null || true)"
[ -z "$INSTALLED_BIN" ] && [ -n "$BIN_DIR" ] && [ -x "$BIN_DIR/$BIN" ] && INSTALLED_BIN="$BIN_DIR/$BIN"
if [ -n "$INSTALLED_BIN" ]; then
  V="$("$INSTALLED_BIN" --version 2>/dev/null || true)"
  echo "Installed $APP_NAME CLI ($BIN\${V:+ $V})."
else echo "Installed $APP_NAME CLI ($SPEC)."; fi
if ! command -v "$BIN" >/dev/null 2>&1 && [ -n "$BIN_DIR" ]; then echo "Add $BIN_DIR to your PATH:"; echo "  export PATH=\\"$BIN_DIR:\\$PATH\\""; fi
echo "Run '$BIN login' or '$BIN --help' to get started."
`;
}

export const installScriptResponse = (config: CliInstallConfig): Response =>
  new Response(renderInstallScript(config), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });

export const createInstallHandler = (config: CliInstallConfig) =>
  httpActionGeneric(async () => installScriptResponse(config));
