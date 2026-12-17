import { defineMachines, type Machines } from "@convex-dev/state-machines";
import { createDesktopRequestMachine } from "@disposabl/kit/server/auth/desktop";
import { components, internal } from "./_generated/api";
import schema from "./schema";

export const desktopRequest = createDesktopRequestMachine();

export const machines: Machines<typeof schema> = defineMachines(schema, [desktopRequest], {
  component: components.stateMachines,
  functions: internal.machines,
});

export const {
  deliverEvent,
  findDueTimers,
  deliverDueTimers,
  listFailingTimers,
  retryFailingTimers,
  wakeTimerLoop,
  pruneHistory,
} = machines.defineFunctions();
