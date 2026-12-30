// Bun watches the manifest. One handles hot reload (including CHANGELOG.md via watchFile).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import "../disposabl.json";

// Trigger a throttled (every 6h), non-blocking background One CLI upgrade check.
try {
  const bg = Bun.spawn([process.execPath, `${import.meta.dir}/install-one.ts`, "--background"], {
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  });
  bg.unref();
} catch {
  // Ignore best-effort upgrade check errors.
}

const rawArgs = Bun.argv.slice(2);
const noCanvas =
  rawArgs.includes("--no-canvas") ||
  process.env.DISPOSABL_CANVAS === "0" ||
  process.env.DISPOSABL_CANVAS === "false";
const oneArgs = rawArgs.filter((a) => a !== "--no-canvas");

// Extract dev port if passed (default One dev port is 3000)
let devPort = Number(process.env.PORT) || 3000;
for (let i = 0; i < oneArgs.length; i++) {
  const a = oneArgs[i]!;
  if (a === "--port" && oneArgs[i + 1] && /^\d+$/.test(oneArgs[i + 1]!)) {
    devPort = Number(oneArgs[i + 1]);
  } else if (a.startsWith("--port=") && /^\d+$/.test(a.slice(7))) {
    devPort = Number(a.slice(7));
  }
}

// Forward packages/backend/.env.local CONVEX_URL -> VITE_CONVEX_URL if unset
const devEnv: Record<string, string | undefined> = { ...process.env };
if (!devEnv.VITE_CONVEX_URL) {
  const backendEnv = resolve(import.meta.dir, "../packages/backend/.env.local");
  if (existsSync(backendEnv)) {
    for (const line of readFileSync(backendEnv, "utf8").split(/\r?\n/)) {
      const m = line.trim().match(/^CONVEX_URL=(.+)$/);
      if (m?.[1]) {
        devEnv.VITE_CONVEX_URL = m[1].trim().replace(/^['"]|['"]$/g, "");
        break;
      }
    }
  }
}

const dev = Bun.spawn(["one", "dev", ...oneArgs], {
  env: devEnv,
  stdio: ["inherit", "inherit", "inherit"],
});

// Automatically launch Disposabl Canvas alongside `bun run dev` on its own dedicated port
// (attach directly to the running One dev server so it can also be streamed in disposabl.dev).
let canvasProc: ReturnType<typeof Bun.spawn> | null = null;
const isNativeTarget = oneArgs.some((a, i) => a === "--target" && oneArgs[i + 1] !== "web") ||
  oneArgs.some((a) => a.startsWith("--target=") && a !== "--target=web");

if (!noCanvas && !isNativeTarget) {
  const kitBin = [
    resolve(import.meta.dir, "../packages/disposabl-kit/bin.mjs"),
    resolve(import.meta.dir, "../node_modules/@disposabl/kit/bin.mjs"),
  ].find((p) => existsSync(p));
  if (kitBin) {
    canvasProc = Bun.spawn(
      [process.execPath, kitBin, "canvas", "--dev-port", String(devPort), "--no-open"],
      {
        env: devEnv,
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
  }
}

const shutdown = (signal: NodeJS.Signals) => {
  try {
    canvasProc?.kill(signal);
  } catch {}
  try {
    dev.kill(signal);
  } catch {}
};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => shutdown(signal));
}

const exitCode = await dev.exited;
try {
  canvasProc?.kill("SIGTERM");
} catch {}
process.exit(exitCode);
