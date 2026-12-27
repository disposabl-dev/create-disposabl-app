import { defineMachines, type Machines } from "@convex-dev/state-machines";
import { notificationDelivery } from "@disposabl/kit/server/notifications/machine";
import { createDesktopRequestMachine } from "@disposabl/kit/server/auth/desktop";
import { components, internal } from "./_generated/api";
import { authenticationEnabled } from "./features";
import schema from "./schema";

export const desktopRequest = createDesktopRequestMachine(authenticationEnabled);

export const machines: Machines<typeof schema> = defineMachines(schema, [desktopRequest, notificationDelivery], {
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
