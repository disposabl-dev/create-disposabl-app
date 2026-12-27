import { findRepoRoot } from "./_util";
import { writeStaticChangelogs } from "./changelog-build";

export const repoRoot = findRepoRoot();
export const syncChangelog = (rootDir = repoRoot) => writeStaticChangelogs(rootDir);
if (import.meta.main) syncChangelog();
