import type { FunctionReference } from "convex/server";
import type { GenericId } from "convex/values";
import type { Endpoint } from "../../server/notifications/schema";

export type NotificationsApi = {
  webKey: FunctionReference<"action", "public", Record<string, never>, string>;
  register: FunctionReference<
    "mutation",
    "public",
    { installation: string; endpoint: Endpoint; refreshOnly?: boolean },
    unknown
  >;
  unregister: FunctionReference<"mutation", "public", { installation: string }, unknown>;
  registered: FunctionReference<"query", "public", { installation: string }, boolean>;
  markRead: FunctionReference<
    "mutation",
    "public",
    {
      installation: string;
      notificationId: GenericId<"notifications">;
      deliveryId?: string;
      actionId?: string;
      opened?: boolean;
    },
    unknown
  >;
  confirmDelivery: FunctionReference<
    "mutation",
    "public",
    { installation: string; notificationId: GenericId<"notifications">; deliveryId?: string },
    unknown
  >;
};

// Explicit property reads preserve Convex anyApi Proxy function references (object spread drops them).
export function buildNotificationsApi(
  notifications: Omit<NotificationsApi, "webKey">,
  webKey: NotificationsApi["webKey"],
): NotificationsApi {
  return {
    webKey,
    register: notifications.register,
    unregister: notifications.unregister,
    registered: notifications.registered,
    markRead: notifications.markRead,
    confirmDelivery: notifications.confirmDelivery,
  };
}
