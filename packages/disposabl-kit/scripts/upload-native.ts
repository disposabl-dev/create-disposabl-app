#!/usr/bin/env bun
import { ConvexHttpClient } from "convex/browser";
import { anyApi as disposabl } from "convex/server";

const [platform, cloudUrl = "https://patient-giraffe-483.convex.cloud"] = process.argv.slice(2);
if (!platform || !["ios", "macos", "android"].includes(platform)) throw new Error("Expected a native platform (ios, macos or android).");

const { ACTIONS_ID_TOKEN_REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN } = process.env;
if (!ACTIONS_ID_TOKEN_REQUEST_URL || !ACTIONS_ID_TOKEN_REQUEST_TOKEN) throw new Error("GitHub OIDC requires id-token: write on the native job.");

const request = new URL(ACTIONS_ID_TOKEN_REQUEST_URL);
request.searchParams.set("audience", cloudUrl);
const identity = await fetch(request, { headers: { Authorization: `Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }, redirect: "error" });
if (!identity.ok) throw new Error(`GitHub OIDC failed (${identity.status}).`);
const { value } = (await identity.json()) as { value?: string };
if (!value) throw new Error("GitHub did not issue an identity token.");

const client = new ConvexHttpClient(cloudUrl, { auth: value });
const artifact = (ext: string) => Bun.file(`apps/app/artifacts/app.${ext}`);
const includeSimulator = platform === "ios" && (await artifact("sim.zip").exists()) && artifact("sim.zip").size > 0;
const uploads = (await client.mutation(disposabl.deployments.index.generateUploadUrls, { platform, includeBundle: false, ...(includeSimulator ? { includeSimulator: true } : {}) })) as Array<{ extension: string; contentType: string; disposition: string; url: string }>;

for (const { extension, contentType, disposition, url } of uploads) {
  const body = artifact(extension);
  if (!body.size) throw new Error(`Missing or empty ${extension} build.`);
  const res = await fetch(url, { method: "PUT", headers: { "Content-Type": contentType, "Content-Disposition": disposition }, body, redirect: "error" }).catch(() => null);
  if (!res?.ok) throw new Error(`Backblaze upload failed for ${extension} (${res?.status ?? "network error"}).`);
  console.log(`Uploaded ${extension} to Backblaze.`);
}
