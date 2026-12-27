import { defineMachine } from "@convex-dev/state-machines";
import { defineSchema, makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { notificationTables, result } from "./schema";

const dispatch = makeFunctionReference<"action">("pushWorker:dispatch");
const ready = (attempt: number, code: string, minimum = 0) => ({
  kind: "queued" as const,
  attempt,
  code,
  dueAt: Date.now() + Math.max(minimum, 5000 * 2 ** (attempt - 1)),
});

export const notificationDelivery = defineMachine(
  defineSchema(notificationTables),
  {
    table: "notificationDeliveries",
    name: "notificationDelivery",
    description:
      "Deliver a single message to one installation with a bounded retry budget.",
    events: {
      server: {
        QUEUE: { dueAt: v.number() },
        RESULT: { attempt: v.number(), result },
      },
    },
    guards: {
      current: "The delivery attempt is stale.",
      accepted: "The provider did not accept the message.",
      retry: "The failure is permanent.",
      budget: "All six attempts were used.",
    },
    states: {
      start: {
        on: {
          QUEUE: {
            to: "queued",
            effect: "queue",
            description: "Schedule this installation for delivery.",
          },
        },
      },
      queued: {
        description: "Waiting until the requested send time or retry deadline.",
        timers: {
          SEND: {
            at: "dueAt",
            description: "Wake the worker when this delivery is due.",
          },
        },
        on: {
          SEND: {
            to: "sending",
            effect: "start",
            job: "dispatch",
            description: "Reserve a numbered attempt and dispatch it.",
          },
        },
      },
      sending: {
        description: "Waiting for a response from the push service.",
        timers: {
          TIMEOUT: {
            at: "deadlineAt",
            after: 90000,
            description: "Recover an abandoned worker after ninety seconds.",
          },
        },
        on: {
          RESULT: [
            {
              guard: ["current", "accepted"],
              to: "accepted",
              effect: "accept",
              description: "Record provider acceptance separately from opens.",
            },
            {
              guard: ["current", "retry", "budget"],
              to: "queued",
              effect: "backoff",
              description:
                "Respect provider backoff and retry transient errors.",
            },
            {
              guard: "current",
              to: "failed",
              effect: "fail",
              description: "Stop on permanent errors or exhaustion.",
            },
          ],
          TIMEOUT: [
            {
              guard: "budget",
              to: "queued",
              effect: "recover",
              description: "Retry after an interrupted attempt.",
            },
            {
              to: "failed",
              effect: "timeout",
              description: "Stop after repeated timeouts.",
            },
          ],
        },
      },
      accepted: { description: "The provider accepted the push." },
      failed: { description: "Delivery stopped with a diagnostic code." },
    },
  },
  {
    guards: {
      current: (_, { state, event }) => state.attempt === event.attempt,
      accepted: (_, { event }) => event.result.status === "accepted",
      retry: (_, { event }) => event.result.status === "retry",
      budget: (_, { state }) => state.attempt < 6,
    },
    effects: {
      queue: async (_, { event }) => ({
        kind: "queued",
        dueAt: event.dueAt,
        attempt: 0,
        code: "scheduled",
      }),
      start: async (_, { state }) => ({
        kind: "sending",
        attempt: state.attempt + 1,
      }),
      backoff: async (_, { state, event }) =>
        ready(state.attempt, event.result.code, event.result.retryAfterMs),
      recover: async (_, { state }) => ready(state.attempt, "timeout"),
      accept: async (_, { state, event }) => ({
        kind: "accepted",
        attempt: state.attempt,
        at: Date.now(),
        code: event.result.code,
        providerId: event.result.providerId,
      }),
      fail: async (_, { state, event }) => ({
        kind: "failed",
        attempt: state.attempt,
        at: Date.now(),
        code: event.result.code,
      }),
      timeout: async (_, { state }) => ({
        kind: "failed",
        attempt: state.attempt,
        at: Date.now(),
        code: "timeout",
      }),
    },
    jobs: {
      dispatch: async (ctx, { id, next }) => {
        if (next.kind === "sending")
          await ctx.scheduler.runAfter(0, dispatch, {
            id,
            attempt: next.attempt,
          });
      },
    },
  },
);
