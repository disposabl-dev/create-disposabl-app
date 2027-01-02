import { analyticsApi, createAnalytics } from "@disposabl/kit/server/analytics";
import { components } from "./_generated/api";
import { env } from "./_generated/server";
import { query } from "./functions";

export const analytics = createAnalytics(components.posthog, env);
export const { config } = analyticsApi({ builders: { query }, env });
