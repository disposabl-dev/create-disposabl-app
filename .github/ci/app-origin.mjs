import { appOrigin, appSlugPattern, hostnameLabel, previewOrigin } from "../../packages/disposabl-kit/server/domains.ts";

const { appSlug } = await Bun.file("disposabl.json").json();
const pullRequest = process.argv[2];
if (appSlug && (pullRequest || process.env.GITHUB_REPOSITORY !== "disposabl-dev/disposabl")) {
  if (appSlug.length > 63 || !appSlugPattern.test(appSlug)) throw Error("Invalid app slug.");
  const repositoryId = Number(process.env.GITHUB_REPOSITORY_ID);
  if (pullRequest && (!Number.isSafeInteger(repositoryId) || repositoryId < 1 || !/^[1-9]\d*$/.test(pullRequest))) {
    throw Error("Invalid preview repository or pull request.");
  }
  const assignedOrigin = pullRequest ? process.env.PREVIEW_PUBLIC_ORIGIN : undefined;
  if (assignedOrigin) {
    const label = hostnameLabel(assignedOrigin.slice("https://".length));
    if (!label || appOrigin(label) !== assignedOrigin) throw Error("Invalid preview origin.");
  }
  console.log(assignedOrigin ?? (pullRequest ? previewOrigin(appSlug, repositoryId, Number(pullRequest)) : appOrigin(appSlug)));
}
