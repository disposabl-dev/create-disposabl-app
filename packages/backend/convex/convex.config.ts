import auth from "@convex-dev/auth/convex.config.js";
import password from "@convex-dev/auth/components/password/convex.config.js";
import username from "@convex-dev/auth/components/username/convex.config.js";
import google from "@convex-dev/auth/components/google/convex.config.js";
import apple from "@convex-dev/auth/components/apple/convex.config.js";
import mcp from "@convex-dev/mcp/convex.config.js";
import stateMachines from "@convex-dev/state-machines/convex.config.js";
import staticHosting from "@convex-dev/static-hosting/convex.config.js";
import files from "@disposabl/kit/server/files/convex.config.js";
import { disposablEnv, installDisposabl } from "@disposabl/kit/server/lib/install";
import posthog from "@posthog/convex/convex.config.js";
import { defineApp } from "convex/server";

const app = defineApp({ env: disposablEnv });
installDisposabl(app, {
  auth: { auth, password, username, google, apple },
  mcp,
  stateMachines,
  staticHosting,
  files,
  posthog,
});

export default app;
