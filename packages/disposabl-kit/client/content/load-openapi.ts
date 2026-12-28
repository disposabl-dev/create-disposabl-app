import { parseOpenApiSpec } from "../openapi/helpers";
import { collectOpenApiSpec } from "../../scripts/openapi-build";
import { watchFile } from "one";
import { loadRouteSeoMeta } from "./load-seo";

export async function loadOpenApiRoute(hasDocs: boolean) {
  watchFile("../../packages/backend/platforms.generated.json");
  watchFile("../../disposabl.json");
  return {
    document: parseOpenApiSpec(collectOpenApiSpec("../..")),
    hasDocs,
    seo: loadRouteSeoMeta("../.."),
  };
}
