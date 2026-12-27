#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { appendStepSummary, readProjectManifest } from "./_util";
import {
  createPlayClient,
  maxSemver,
  mintPlayAccessToken,
  readPlayStoreVersionInfoFromEdit,
  resolveStoreVersion,
} from "./store-version";

export async function deliverAndroid(aabArg: string): Promise<void> {
  const aabPath = resolve(aabArg),
    credentials = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT?.trim();
  if (!existsSync(aabPath)) throw new Error(`Missing signed AAB at ${aabPath}`);
  if (!credentials) {
    console.log(
      "::notice::Skipping automatic Google Play internal testing upload (GOOGLE_PLAY_SERVICE_ACCOUNT not set).",
    );
    appendStepSummary(
      "- **Google Play Testing**: Skipped — configure GitHub secret `GOOGLE_PLAY_SERVICE_ACCOUNT` to auto-deliver merges on `main` to Google Play Internal Testing.",
    );
    return;
  }
  const project = readProjectManifest(process.cwd()),
    packageName = project.androidId || project.id!;
  const versionCode = Number(
    process.env.APP_BUILD_NUMBER || 30000 + Number(process.env.GITHUB_RUN_NUMBER || 1),
  );
  const track = process.env.PLAY_TRACK || "internal";
  if (track === "production")
    throw new Error(
      "Refusing to auto-publish to Google Play production track. Use internal or alpha.",
    );
  const api = createPlayClient(packageName, await mintPlayAccessToken(credentials));
  const edit = await api("POST", "/edits", { body: {} });
  if (typeof edit?.id !== "string" || !edit.id)
    throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  let committed = false;

  try {
    const playVersionInfo = await readPlayStoreVersionInfoFromEdit(api, editPath).catch(() => null);
    const resolved = await resolveStoreVersion({
      platform: "android",
      floorVersion: maxSemver(project.version || "1.0.0", process.env.APP_VERSION),
      bundleId: packageName,
      requestedBuildNumber: versionCode,
      cwd: process.cwd(),
      playVersionInfo,
    });
    const version = resolved.effectiveVersion,
      versionNote = `[${resolved.source}] ${resolved.reason}`;
    console.log(`Resolved Play Testing release label ${version} (${versionCode}) ${versionNote}`);

    try {
      const uploaded = await api("POST", `${editPath}/bundles?uploadType=media`, {
        body: readFileSync(aabPath),
        contentType: "application/octet-stream",
        upload: true,
      });
      if (Number(uploaded?.versionCode) !== versionCode)
        throw new Error(
          `Uploaded bundle versionCode ${uploaded?.versionCode} did not match expected ${versionCode}.`,
        );
    } catch (e: any) {
      if (!(
        [400, 403, 409].includes(e?.status) &&
        /already (?:been )?used|already exists/i.test(e?.apiMessage || e?.message || "")
      ))
        throw e;
      if (
        !((await api("GET", `${editPath}/bundles`))?.bundles ?? []).some(
          (b: any) => Number(b?.versionCode) === versionCode,
        )
      )
        throw e;
      console.log(`Bundle versionCode ${versionCode} is already uploaded; assigning to ${track}.`);
    }

    const assign = async (status: string) => {
      await api("PUT", `${editPath}/tracks/${encodeURIComponent(track)}`, {
        body: {
          track,
          releases: [
            { name: `${version} (${versionCode})`, versionCodes: [String(versionCode)], status },
          ],
        },
      });
      await api("POST", `${editPath}:commit`);
    };
    let releaseStatus = "completed";
    try {
      await assign("completed");
    } catch (e: any) {
      if (!(
        [400, 403].includes(e?.status) &&
        /only releases with status draft may be created on draft app/i.test(
          e?.apiMessage || e?.message || "",
        )
      ))
        throw e;
      releaseStatus = "draft";
      await assign("draft");
    }
    committed = true;
    appendStepSummary(
      `- **Google Play Testing (${track}, ${releaseStatus})**: Uploaded \`${packageName}\` v${version} (${versionCode}) — ${versionNote} — [Install via Play Testing](https://play.google.com/apps/testing/${packageName})`,
    );
  } finally {
    if (!committed) await api("DELETE", editPath).catch(() => {});
  }
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error("Usage: disposabl-kit deliver-android <path-to-aab>");
  await deliverAndroid(process.argv[2]);
}
