import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { cliConfig } from "../cli.generated";
import { components } from "./_generated/api";
import { features } from "./features";
import { registerRoutes } from "./platformKeys";

export default createHttpRouter(components.staticHosting, registerRoutes, [], {
  features,
  cliConfig,
});
