import { v } from "convex/values";

export const deploymentEnv = { DISPOSABL_SITE_URL: v.optional(v.string()) };
export type DeploymentEnv = { DISPOSABL_SITE_URL?: string; CONVEX_SITE_URL?: string };

// Only deployment-controlled values may receive credentials or checkout redirects.
export function deploymentUrl(value: string): URL {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:"))
  ) {
    throw new Error("Expected an HTTPS deployment URL or local development URL.");
  }
  return url;
}

export function requireRootOrigin(
  value: string,
  error = "Expected an HTTPS origin or local development URL.",
): URL {
  let url: URL;
  try {
    url = deploymentUrl(value.trim());
  } catch {
    throw new Error(error);
  }
  if (url.pathname !== "/" || url.search || url.hash) throw new Error(error);
  return url;
}

export function deploymentOrigin(env: DeploymentEnv): string {
  const site = env.DISPOSABL_SITE_URL?.trim() || env.CONVEX_SITE_URL?.trim();
  if (!site) throw new Error("Configure DISPOSABL_SITE_URL or CONVEX_SITE_URL.");
  return deploymentUrl(site).origin;
}
