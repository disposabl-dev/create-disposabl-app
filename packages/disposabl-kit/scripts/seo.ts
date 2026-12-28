import { findRepoRoot } from "./_util";
import { writeStaticSeo } from "./seo-build";

export const repoRoot = findRepoRoot();
export const syncStaticSeo = (rootDir = repoRoot) => writeStaticSeo(rootDir);
if (import.meta.main) await syncStaticSeo();
