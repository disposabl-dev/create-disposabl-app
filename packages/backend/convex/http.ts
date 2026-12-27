import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { catalog } from "../../../payments";
import platforms from "../platforms.generated.json";
import { components } from "./_generated/api";
import { env } from "./_generated/server";
import { features } from "./features";
import { registerRoutes } from "./platformKeys";

export default createHttpRouter(components.staticHosting, registerRoutes, [], {
  features,
  cliConfig: platforms.cli,
  feedback: { env },
  payments: { env, catalog },
  notifications: true,
});
