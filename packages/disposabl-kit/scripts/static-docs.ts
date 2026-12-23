import { findRepoRoot, writeStaticDocsAndOpenApi } from "./docs-build";

export const repoRoot = findRepoRoot();

export function syncStaticDocsAndOpenApi(rootDir = repoRoot) {
  return writeStaticDocsAndOpenApi(rootDir);
}

if (import.meta.main) {
  syncStaticDocsAndOpenApi();
}
