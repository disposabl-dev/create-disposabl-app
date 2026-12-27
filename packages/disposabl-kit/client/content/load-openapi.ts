import { parseOpenApiSpec } from "../openapi/helpers";
import { collectOpenApiSpec } from "../../scripts/openapi-build";
import { watchFile } from "one";

export async function loadOpenApiRoute(hasDocs: boolean) {
  watchFile("../../packages/backend/platforms.generated.json");
  watchFile("../../disposabl.json");
  return { document: parseOpenApiSpec(collectOpenApiSpec("../..")), hasDocs };
}
