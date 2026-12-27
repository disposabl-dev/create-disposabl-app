import { notificationsApi } from "@disposabl/kit/server/notifications/api";
import { components } from "./_generated/api";
import { features } from "./features";
import { internalMutation, internalQuery, mutation, query } from "./functions";

export const {
  register, unregister, preference, send, sendMany, publish, cancel, inbox,
  confirmDelivery, markRead, recordReceipt, receipt, prepare, finish, sign,
  ensureKeys, webKeys, purge, status, insights, registered,
} = notificationsApi({
  builders: { mutation, internalMutation, query, internalQuery },
  features,
  auth: components.auth,
});
