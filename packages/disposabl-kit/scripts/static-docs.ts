import { findRepoRoot } from "./_util";
import { writeStaticDocsAndOpenApi } from "./docs-build";

export const repoRoot = findRepoRoot();
export const syncStaticDocsAndOpenApi = (rootDir = repoRoot) => writeStaticDocsAndOpenApi(rootDir);
if (import.meta.main) syncStaticDocsAndOpenApi();
