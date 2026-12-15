import { ConvexHttpClient } from "convex/browser";
import { anyApi as disposabl } from "convex/server";

// Native builds belong to Disposabl, even when the app has its own Convex project.
const [platform, cloudUrl = "https://patient-giraffe-483.convex.cloud"] = process.argv.slice(2);
if (!["ios", "macos", "android"].includes(platform)) {
  throw new Error("Expected a native platform (ios, macos or android).");
}

const { ACTIONS_ID_TOKEN_REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN } = process.env;
if (!ACTIONS_ID_TOKEN_REQUEST_URL || !ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
  throw new Error("GitHub OIDC requires id-token: write on the native job.");
}
const request = new URL(ACTIONS_ID_TOKEN_REQUEST_URL);
request.searchParams.set("audience", cloudUrl);
const identity = await fetch(request, {
  headers: { Authorization: `Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
  redirect: "error",
});
if (!identity.ok) throw new Error(`GitHub OIDC failed (${identity.status}).`);
const { value } = await identity.json();
if (!value) throw new Error("GitHub did not issue an identity token.");

const client = new ConvexHttpClient(cloudUrl, { auth: value });
const artifact = (extension) => Bun.file(`apps/app/artifacts/app.${extension}`);
const uploads = await client.mutation(disposabl.deployments.index.generateUploadUrls, {
  platform,
  includeBundle: false,
});

for (const { fileId, method = "POST", extension, contentType, disposition, url } of uploads) {
  const body = artifact(extension);
  if (!body.size) throw new Error(`Missing or empty ${extension} build.`);
  const headers =
    method === "PUT"
      ? { "Content-Type": contentType, "Content-Disposition": disposition }
      : { "Content-Type": contentType };
  const response = await fetch(url, { method, headers, body, redirect: "error" }).catch(() => null);
  if (!response?.ok) {
    throw new Error(`Storage upload failed for ${extension} (${response?.status ?? "network error"}).`);
  }
  if (method === "POST") {
    const data = await response.json().catch(() => null);
    if (!data?.storageId) throw new Error(`Convex storage did not return a storageId for ${extension}.`);
    await client.mutation(disposabl.deployments.index.completeUpload, {
      fileId,
      storageId: data.storageId,
    });
  }
  console.log(`Uploaded ${extension} to Convex storage.`);
}
