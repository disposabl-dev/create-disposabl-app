import { createPlatforms, DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS } from "@disposabl/kit/server/lib/platforms.js";
import app from "../../../disposabl.json";
import modules from "../platforms.generated";
import { components } from "./_generated/api";
import { env } from "./_generated/server";
import { analytics } from "./analytics";

const platforms = createPlatforms(components.mcp, modules, {
  name: app.name,
  version: "0.1.0",
  consentUrl: new URL("/connect", env.CONVEX_SITE_URL).href,
  clientMetadataDocumentHosts: [...DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS],
  hosting: components.staticHosting,
  analytics,
});

export const { registerRoutes } = platforms;
export const { createApiKey, listConnections, revokeConnection, getAuthRequest, authorize } = platforms.api;
