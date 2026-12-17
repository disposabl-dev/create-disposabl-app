import {
  advanceTime,
  listHistoryOf,
  listWorkerJobs,
  register as registerStateMachines,
} from "@convex-dev/state-machines/test";
import { authenticationEnabled } from "@disposabl/kit/features";
import { DESKTOP_REQUEST_LIFETIME_MS } from "@disposabl/kit/server/auth/desktop";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
  }),
};

function setupTest() {
  const t = convexTest(schema, modules);
  const stateMachines = registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  return { t, stateMachines };
}

function fakeBytes(length: number, fill = 7) {
  const bytes = new Uint8Array(length);
  bytes.fill(fill);
  return bytes.buffer;
}

describe("native desktopRequest state machine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("internal viewer exposes overview and is not publicly callable", async () => {
    const { t } = setupTest();
    expect("viewer" in api).toBe(false);
    const overview = await t.query(internal.viewer.getOverview, {});
    expect(overview?.machines.map((m) => m.name)).toContain("desktopRequest");
  });

  describe.runIf(authenticationEnabled)("when authentication is enabled", () => {
    test("full happy path: start -> approve (normalized code) -> collect -> history", async () => {
      const { t, stateMachines } = setupTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const authed = t.withIdentity({ subject: userId });

      const started = await t.mutation(api.auth.startDesktop, {
        publicKey: fakeBytes(294, 1),
      });
      expect(started.code).toHaveLength(8);

      const pendingStatus = await t.query(api.auth.desktopStatus, {
        request: started.id,
      });
      expect(pendingStatus).toEqual({
        id: started.id,
        publicKey: fakeBytes(294, 1),
        approved: false,
      });

      // Cannot collect before approval
      const premature = await t.mutation(api.auth.takeDesktop, {
        id: started.id,
        proof: started.proof,
        cancel: false,
      });
      expect(premature).toBeNull();

      // Approve with lowercase dashed code (normalized cleanly)
      const sealed = fakeBytes(256, 9);
      const formattedCode = `${started.code.slice(0, 4).toLowerCase()}-${started.code.slice(4).toLowerCase()}`;
      const approved = await authed.mutation(api.auth.approveDesktop, {
        id: started.id,
        code: formattedCode,
        sealed,
      });
      expect(approved).toBe("approved");

      const approvedStatus = await t.query(api.auth.desktopStatus, {
        request: started.id,
      });
      expect(approvedStatus?.approved).toBe(true);

      // Collect once
      const collected = await t.mutation(api.auth.takeDesktop, {
        id: started.id,
        proof: started.proof,
        cancel: false,
      });
      expect(collected).toEqual({ sealed, userId });

      // Second collection is rejected and row is in final state with sealed secret erased
      const second = await t.mutation(api.auth.takeDesktop, {
        id: started.id,
        proof: started.proof,
        cancel: false,
      });
      expect(second).toBeNull();

      const finalRow = await t.run((ctx) => ctx.db.get("desktopRequests", started.id));
      expect(finalRow?.state).toEqual({ kind: "collected" });

      // Transition history is recorded in the stateMachines component
      const history = await listHistoryOf(t, stateMachines, "desktopRequest", started.id);
      expect(history.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
        "start->pending:START",
        "pending->approved:APPROVE",
        "approved->collected:COLLECT",
      ]);
    });

    test("locks after 5 incorrect approval attempts", async () => {
      const { t } = setupTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const authed = t.withIdentity({ subject: userId });

      const started = await t.mutation(api.auth.startDesktop, {
        publicKey: fakeBytes(294, 2),
      });
      const wrongCode = started.code === "00000000" ? "FFFFFFFF" : "00000000";

      for (let i = 0; i < 4; i++) {
        const res = await authed.mutation(api.auth.approveDesktop, {
          id: started.id,
          code: wrongCode,
          sealed: fakeBytes(256, 3),
        });
        expect(res).toBe("incorrect");
      }

      // 5th wrong attempt transitions to locked
      const fifth = await authed.mutation(api.auth.approveDesktop, {
        id: started.id,
        code: wrongCode,
        sealed: fakeBytes(256, 3),
      });
      expect(fifth).toBe("expired");

      const row = await t.run((ctx) => ctx.db.get("desktopRequests", started.id));
      expect(row?.state).toEqual({ kind: "locked" });
    });

    test("cancels pending request cleanly", async () => {
      const { t } = setupTest();
      const started = await t.mutation(api.auth.startDesktop, {
        publicKey: fakeBytes(294, 4),
      });

      const res = await t.mutation(api.auth.takeDesktop, {
        id: started.id,
        proof: started.proof,
        cancel: true,
      });
      expect(res).toBeNull();

      const row = await t.run((ctx) => ctx.db.get("desktopRequests", started.id));
      expect(row?.state).toEqual({ kind: "cancelled" });
    });

    test("timer automatically expires pending request and worker goes idle", async () => {
      const { t } = setupTest();
      const started = await t.mutation(api.auth.startDesktop, {
        publicKey: fakeBytes(294, 5),
      });

      // Advance just before deadline: still pending
      await advanceTime(t, DESKTOP_REQUEST_LIFETIME_MS - 1_000);
      const before = await t.run((ctx) => ctx.db.get("desktopRequests", started.id));
      expect(before?.state.kind).toBe("pending");

      // Advance past deadline: Batch Worker delivers EXPIRE
      await advanceTime(t, 2_000);
      const after = await t.run((ctx) => ctx.db.get("desktopRequests", started.id));
      expect(after?.state).toEqual({ kind: "expired" });

      // Status query returns null
      const status = await t.query(api.auth.desktopStatus, { request: started.id });
      expect(status).toBeNull();

      // No pending deadlines remain, so worker loop is fully asleep
      expect(await listWorkerJobs(t)).toEqual([]);
    });
  });

  describe.runIf(!authenticationEnabled)("when authentication is disabled", () => {
    test("rejects desktop sign-in requests cleanly", async () => {
      const { t } = setupTest();
      await expect(
        t.mutation(api.auth.startDesktop, { publicKey: fakeBytes(294, 1) }),
      ).rejects.toThrow(/Invalid desktop request/);
    });
  });
});
