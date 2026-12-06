import { v } from "convex/values";
import { platform } from "./platform";
import {
  env, internalAction as action, internalMutation as mutation, internalQuery as query, query as publicQuery,
} from "../../backend/convex/_generated/server";

const macInstallUrlPattern = /^https:\/\/(?:www\.)?appdrop\.app\/d\/[a-zA-Z0-9]+\/?$/;

function expose<Definition, Registered>(
  builder: (definition: Definition) => Registered,
  kind: "query" | "mutation" | "action",
) {
  return (definition: Definition & {
    args: unknown;
    returns: unknown;
    description?: string;
    platforms?: true;
    feature?: "authentication" | "payments";
    readOnly?: true;
  }): Registered => {
    const registered = builder(definition);
    if (definition.platforms) {
      const { args, returns, description, feature, readOnly } = definition;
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
  returns: v.object({
    authentication: v.boolean(),
    payments: v.boolean(),
    credentials: v.boolean(),
    consent: v.boolean(),
  }),
  handler: () => {
    const { authentication, payments, credentials, consent } = platform;
    return { authentication, payments, credentials, consent };
  },
});

export const macUpdate = publicQuery({
  args: {},
  returns: v.object({
    available: v.boolean(),
    url: v.string(),
    buildNumber: v.number(),
  }),
  handler: () => {
    const raw = env.EXACT_INSTALL_MACOS?.trim();
    if (!raw) return { available: false, url: "", buildNumber: 0 };
    try {
      const parsed = JSON.parse(raw) as { url?: unknown; buildNumber?: unknown };
      if (
        typeof parsed.url === "string" &&
        macInstallUrlPattern.test(parsed.url) &&
        typeof parsed.buildNumber === "number" &&
        Number.isSafeInteger(parsed.buildNumber) &&
        parsed.buildNumber > 0
      ) {
        return { available: true, url: parsed.url, buildNumber: parsed.buildNumber };
      }
    } catch {
      // Ignore malformed release metadata.
    }
    return { available: false, url: "", buildNumber: 0 };
  },
});
