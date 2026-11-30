import { existsSync, readFileSync } from "node:fs";

const runtime = "/dev/shm/disposabl";

export function sandboxSession() {
  const origin = process.env.DISPOSABL_SANDBOX_ORIGIN;
  try {
    const session = JSON.parse(readFileSync(`${runtime}/session.json`, "utf8"));
    if (!session || typeof session.origin !== "string" || (origin && session.origin !== origin) ||
        !Number.isFinite(session.expiresAt) || Date.now() >= session.expiresAt ||
        !/^dsp_sandbox_[a-f0-9]{64}$/.test(session.token)) return { origin: origin || session?.origin };
    return { origin: session.origin, token: session.token };
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    return origin || existsSync(runtime) ? { origin } : null;
  }
}
