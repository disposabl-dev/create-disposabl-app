import { writeStaticChangelogs } from "./changelog-build";
import { findRepoRoot } from "./markdown-utils";

export const repoRoot = findRepoRoot();

export function syncChangelog(rootDir = repoRoot) {
  return writeStaticChangelogs(rootDir);
}

if (import.meta.main) {
  syncChangelog();
}
