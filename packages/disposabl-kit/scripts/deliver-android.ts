#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { appendStepSummary, readAppManifest } from "./_util";
import {
  createPlayClient,
  isPlayPackageNotFoundError,
  maxSemver,
  mintPlayAccessToken,
  readPlayStoreVersionInfoFromEdit,
  resolveStoreVersion,
  type PlayClient,
} from "./store-version";

export const PUBLISHING_DOCS_URL = "https://www.disposabl.dev/docs/publishing";
export const PLAY_CONSOLE_URL = "https://play.google.com/console";

export type AndroidPreflightResult =
  | { status: "ready"; editId: string; editPath: string }
  | {
      status: "setup_required";
      reason: "package_not_found";
      message: string;
    };

export type AndroidDeliverResult =
  | { status: "skipped"; reason: "missing_credentials" }
  | {
      status: "setup_required";
      packageName: string;
      reason: "package_not_found" | "first_upload_required";
      message: string;
    }
  | {
      status: "uploaded";
      packageName: string;
      version: string;
      versionCode: number;
      track: string;
      releaseStatus: "completed" | "draft";
    };

export interface DeliverAndroidOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  summary?: (line: string) => void;
  log?: (line: string) => void;
}

export function isPlayFirstUploadRequiredError(err: unknown): boolean {
  if (isPlayPackageNotFoundError(err)) return true;
  const e = err as { status?: number; apiMessage?: string; message?: string } | null;
  if (e?.status !== 400 && e?.status !== 403) return false;
  const msg = `${e.apiMessage ?? ""} ${e.message ?? ""}`;
  return /upload (?:an? |the )?(?:first |initial |at least one )?(?:apk|app bundle|bundle).*(?:play console|manually)|must (?:first )?upload.*(?:play console)/i.test(
    msg,
  );
}

export async function preflightAndroidStoreDelivery(
  api: PlayClient,
  packageName: string,
): Promise<AndroidPreflightResult> {
  let edit: any;
  try {
    edit = await api("POST", "/edits", { body: {} });
  } catch (e: unknown) {
    if (isPlayPackageNotFoundError(e)) {
      return {
        status: "setup_required",
        reason: "package_not_found",
        message: `Package "${packageName}" was not found in Google Play Console (HTTP 404).`,
      };
    }
    throw e;
  }
  if (typeof edit?.id !== "string" || !edit.id) {
    throw new Error("Google Play did not return an edit ID.");
  }
  return {
    status: "ready",
    editId: edit.id,
    editPath: `/edits/${encodeURIComponent(edit.id)}`,
  };
}

function reportAndroidSetupRequired(
  packageName: string,
  detail: string,
  log: (line: string) => void,
  summary: (line: string) => void,
): void {
  log(
    `::notice title=Google Play Testing: Setup required::${detail} Native build and artifact upload run independently; Google Play upload skipped until the app is created and its first signed .aab is uploaded manually in Play Console. Run \`disposabl publish setup --store play\` or see ${PUBLISHING_DOCS_URL}.`,
  );
  summary(
    `- **Google Play Testing**: **Setup required** — ${detail} Native build and artifact upload run independently of store delivery. Create \`${packageName}\` in [Google Play Console](${PLAY_CONSOLE_URL}) and upload the first signed \`.aab\` manually (or run \`disposabl publish setup --store play\`) — see [Publishing docs](${PUBLISHING_DOCS_URL}).`,
  );
}

export async function deliverAndroid(
  aabArg: string,
  opts: DeliverAndroidOptions = {},
): Promise<AndroidDeliverResult> {
  const cwd = opts.cwd ?? process.cwd(),
    env = opts.env ?? process.env,
    fetchImpl = opts.fetchImpl ?? fetch,
    summary = opts.summary ?? appendStepSummary,
    log = opts.log ?? console.log;
  const aabPath = resolve(cwd, aabArg),
    credentials = env.GOOGLE_PLAY_SERVICE_ACCOUNT?.trim();
  if (!existsSync(aabPath)) throw new Error(`Missing signed AAB at ${aabPath}`);
  if (!credentials) {
    log(
      "::notice::Skipping automatic Google Play internal testing upload (GOOGLE_PLAY_SERVICE_ACCOUNT not set).",
    );
    summary(
      "- **Google Play Testing**: Skipped — configure GitHub secret `GOOGLE_PLAY_SERVICE_ACCOUNT` to auto-deliver merges on `main` to Google Play Internal Testing.",
    );
    return { status: "skipped", reason: "missing_credentials" };
  }
  const app = readAppManifest(cwd),
    packageName = (app.androidId || app.id || "").trim();
  if (!packageName) {
    throw new Error("Missing Android package name (androidId or id) in disposabl.json.");
  }
  const versionCode = Number(env.APP_BUILD_NUMBER || 30000 + Number(env.GITHUB_RUN_NUMBER || 1));
  const track = env.PLAY_TRACK || "internal";
  if (track === "production")
    throw new Error(
      "Refusing to auto-publish to Google Play production track. Use internal or alpha.",
    );
  const api = createPlayClient(
    packageName,
    await mintPlayAccessToken(credentials, fetchImpl),
    fetchImpl,
  );
  const preflight = await preflightAndroidStoreDelivery(api, packageName);
  if (preflight.status === "setup_required") {
    reportAndroidSetupRequired(packageName, preflight.message, log, summary);
    return {
      status: "setup_required",
      packageName,
      reason: preflight.reason,
      message: preflight.message,
    };
  }
  const editPath = preflight.editPath;
  let committed = false;

  try {
    const playVersionInfo = await readPlayStoreVersionInfoFromEdit(api, editPath).catch(() => null);
    const resolved = await resolveStoreVersion({
      platform: "android",
      floorVersion: maxSemver(app.version || "1.0.0", env.APP_VERSION),
      bundleId: packageName,
      requestedBuildNumber: versionCode,
      cwd,
      playVersionInfo,
      fetchImpl,
    });
    const version = resolved.effectiveVersion,
      versionNote = `[${resolved.source}] ${resolved.reason}`;
    log(`Resolved Play Testing release label ${version} (${versionCode}) ${versionNote}`);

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
      if (isPlayFirstUploadRequiredError(e)) {
        const message = `Package "${packageName}" requires its first signed .aab to be uploaded manually through Google Play Console.`;
        reportAndroidSetupRequired(packageName, message, log, summary);
        return {
          status: "setup_required",
          packageName,
          reason: "first_upload_required",
          message,
        };
      }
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
      log(`Bundle versionCode ${versionCode} is already uploaded; assigning to ${track}.`);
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
    let releaseStatus: "completed" | "draft" = "completed";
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
    summary(
      `- **Google Play Testing (${track}, ${releaseStatus})**: Uploaded \`${packageName}\` v${version} (${versionCode}) — ${versionNote} — [Install via Play Testing](https://play.google.com/apps/testing/${packageName})`,
    );
    return { status: "uploaded", packageName, version, versionCode, track, releaseStatus };
  } finally {
    if (!committed) await api("DELETE", editPath).catch(() => {});
  }
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error("Usage: disposabl-kit deliver-android <path-to-aab>");
  await deliverAndroid(process.argv[2]);
}
