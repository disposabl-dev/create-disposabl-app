import { findRepoRoot } from "./_util";
import { writeStaticDocsAndOpenApi } from "./docs-build";
import { writeStaticSeo } from "./seo-build";

export const repoRoot = findRepoRoot();
export async function syncStaticDocsAndOpenApi(rootDir = repoRoot) {
  const docsResult = writeStaticDocsAndOpenApi(rootDir);
  const seoResult = await writeStaticSeo(rootDir);
  return { docsResult, seoResult };
}
if (import.meta.main) await syncStaticDocsAndOpenApi();
