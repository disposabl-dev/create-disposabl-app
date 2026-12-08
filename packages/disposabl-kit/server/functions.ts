import { v } from "convex/values";
import { platform } from "./platform";
import {
  env, internalAction as action, internalMutation as mutation, internalQuery as query, query as publicQuery,
} from "../../backend/convex/_generated/server";

const PATTERNS = {
  appdrop: /^https:\/\/(?:www\.)?appdrop\.app\/d\/[a-zA-Z0-9]+\/?$/,
  testflight: /^https:\/\/(?:beta\.itunes\.apple\.com\/v1\/app\/[1-9][0-9]{0,15}|testflight\.apple\.com\/join\/[a-zA-Z0-9_-]+)\/?$/,
  play: /^https:\/\/play\.google\.com\/apps\/testing\/[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/,
  github: /^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/releases\/download\/[^\s"'<>]+$/,
};

export type NativeUpdatePlatform = "ios" | "android" | "macos" | "linux" | "windows";
export type NativeUpdateInfo = { available: boolean; url: string; buildNumber: number; channel: string; live: boolean };
const emptyNativeUpdate: NativeUpdateInfo = { available: false, url: "", buildNumber: 0, channel: "", live: false };
const posInt = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const matchUrl = (url: unknown, pattern: RegExp, build: number | null, channel: string, live: boolean) =>
  typeof url === "string" && pattern.test(url) && build !== null ? { available: true, url, buildNumber: build, channel, live } : null;

export function parseNativeUpdate(platformName: NativeUpdatePlatform, raw: string | undefined): NativeUpdateInfo {
  const trimmed = raw?.trim();
  if (!trimmed) return emptyNativeUpdate;
  try {
    const p = JSON.parse(trimmed) as Record<string, unknown>;
    const live = p.live === true;
    const build = posInt(p.buildNumber);
    if (platformName === "ios") {
      return matchUrl(p.testflightUrl, PATTERNS.testflight, posInt(p.testflightBuildNumber), "testflight", live)
        ?? matchUrl(p.url, PATTERNS.appdrop, build, "direct", live) ?? emptyNativeUpdate;
    }
    if (platformName === "android") {
      if (p.playPending === true && p.playDelivered !== true) return emptyNativeUpdate;
      return matchUrl(p.url, PATTERNS.play, build, "play-internal", live)
        ?? matchUrl(p.url, PATTERNS.appdrop, build, "direct", live) ?? emptyNativeUpdate;
    }
    return matchUrl(p.url, platformName === "macos" ? PATTERNS.appdrop : PATTERNS.github, build, "direct", live) ?? emptyNativeUpdate;
  } catch { return emptyNativeUpdate; }
}

const readPlatformInstallEnv = (p: NativeUpdatePlatform) =>
  (env as Record<string, string | undefined>)[`EXACT_INSTALL_${p.toUpperCase()}`];

function expose<D, R>(builder: (definition: D) => R, kind: "query" | "mutation" | "action") {
  return (def: D & { args: unknown; returns: unknown; description?: string; platforms?: true; feature?: "authentication" | "payments"; readOnly?: true }): R => {
    const registered = builder(def);
    if (def.platforms) {
      const { args, returns, description, feature, readOnly } = def;
      Object.assign(registered as object, { platform: { args, returns, description, kind, feature, readOnly } });
    }
    return registered;
  };
}

export const internalQuery = expose(query, "query");
export const internalMutation = expose(mutation, "mutation");
export const internalAction = expose(action, "action");

export const features = publicQuery({
  args: {},
  returns: v.object({ authentication: v.boolean(), payments: v.boolean(), credentials: v.boolean(), consent: v.boolean() }),
  handler: () => ({ authentication: platform.authentication, payments: platform.payments, credentials: platform.credentials, consent: platform.consent }),
});

export const nativeUpdate = publicQuery({
  args: { platform: v.union(v.literal("ios"), v.literal("android"), v.literal("macos"), v.literal("linux"), v.literal("windows")) },
  returns: v.object({ available: v.boolean(), url: v.string(), buildNumber: v.number(), channel: v.string(), live: v.boolean() }),
  handler: (_ctx, { platform: name }) => parseNativeUpdate(name, readPlatformInstallEnv(name)),
});

export const macUpdate = publicQuery({
  args: {},
  returns: v.object({ available: v.boolean(), url: v.string(), buildNumber: v.number() }),
  handler: () => {
    const { available, url, buildNumber } = parseNativeUpdate("macos", readPlatformInstallEnv("macos"));
    return { available, url, buildNumber };
  },
});
