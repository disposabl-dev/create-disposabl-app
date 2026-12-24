import { verifyFeedbackJwt } from "@disposabl/kit/server/feedback";
import { convexTest } from "convex-test";
import { afterEach, expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

const savedCloudUrl = process.env.CONVEX_CLOUD_URL;

afterEach(() => {
  if (savedCloudUrl === undefined) delete process.env.CONVEX_CLOUD_URL;
  else process.env.CONVEX_CLOUD_URL = savedCloudUrl;
});

test("saves scrubbed feedback first, retains it on relay failure, and forwards to /api/feedback with a deployment JWT", async () => {
  process.env.CONVEX_CLOUD_URL = "https://example.convex.cloud";
  const t = convexTest(schema, modules);
  const original = globalThis.fetch;
  const requests: Array<{ url: string; auth: string; rawBody: string; body: Record<string, unknown> }> = [];
  let failRelay = true;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const rawBody = String(init?.body ?? "");
    requests.push({
      url,
      auth: new Headers(init?.headers).get("Authorization") ?? "",
      rawBody,
      body: JSON.parse(rawBody || "{}"),
    });
    if (failRelay) return new Response("Relay unavailable", { status: 503 });
    return Response.json({
      status: "ok",
      aiProcessed: true,
      deduplicated: false,
      issueNumber: 42,
      issueUrl: "https://github.com/acme/app/issues/42",
    });
  }) as typeof fetch;

  try {
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob(["Bearer secret_token_abcdefghijk"], { type: "text/plain" })),
    );
    const report = await t.mutation(api.feedback.submit, {
      kind: "bug",
      message: "Checkout failed with Bearer secret_token_abcdefghijk",
      platform: "web",
      attachments: [{ storageId, filename: "debug.txt", contentType: "text/plain" }],
    });
    expect(report.accepted).toBe(true);

    const saved = await t.query(internal.feedback.get, { reportId: report.reportId });
    expect(saved).toMatchObject({
      reportId: report.reportId,
      kind: "bug",
      message: "Checkout failed with Bearer [redacted]",
      source: "human",
      platform: "web",
      status: "pending",
      attempts: 0,
    });
    expect(saved?.attachments).toHaveLength(1);

    const originalError = console.error;
    console.error = () => {};
    try {
      await t.finishAllScheduledFunctions(() => new Promise((resolve) => setTimeout(resolve, 5)));
    } finally {
      console.error = originalError;
    }

    const afterFailure = await t.query(internal.feedback.get, { reportId: report.reportId });
    expect(afterFailure).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "Feedback relay failed (HTTP 503)",
    });
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).not.toBeNull();

    failRelay = false;
    const forwarded = await t.action(internal.feedback.process, { reportId: report.reportId });
    expect(forwarded).toEqual({
      delivered: true,
      aiProcessed: true,
      deduplicated: false,
      issueNumber: 42,
      issueUrl: "https://github.com/acme/app/issues/42",
    });

    const afterSuccess = await t.query(internal.feedback.get, { reportId: report.reportId });
    expect(afterSuccess).toMatchObject({
      status: "forwarded",
      attachments: [],
      attempts: 2,
      aiProcessed: true,
      deduplicated: false,
      issueNumber: 42,
      issueUrl: "https://github.com/acme/app/issues/42",
    });
    expect(afterSuccess?.lastError).toBeUndefined();
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).toBeNull();

    expect(requests.map((r) => r.url)).toEqual([
      "https://example.convex.site/api/feedback",
      "https://example.convex.site/api/feedback",
    ]);
    const verified = await verifyFeedbackJwt(requests[1].auth.replace(/^Bearer /, ""), {
      issuer: "https://example.convex.cloud",
      expectedAudiences: ["https://example.convex.site/api/feedback"],
      rawBody: requests[1].rawBody,
      jwks: await t.jwks(),
    });
    expect(verified.issuer).toBe("https://example.convex.cloud");
    expect(verified.reportId).toBe(report.reportId);
    expect(requests[1].body).toMatchObject({
      reportId: report.reportId,
      kind: "bug",
      source: "human",
      platform: "web",
      message: "Checkout failed with Bearer [redacted]",
      attachments: [{ filename: "debug.txt", contentType: "text/plain" }],
    });
    expect(atob(String((requests[1].body.attachments as Array<{ base64: string }>)[0].base64))).toBe(
      "Bearer [redacted]",
    );

    // Re-running process on an already-forwarded report is a no-op.
    const repeat = await t.action(internal.feedback.process, { reportId: report.reportId });
    expect(repeat).toEqual(forwarded);
    expect(requests).toHaveLength(2);
  } finally {
    globalThis.fetch = original;
  }
});
