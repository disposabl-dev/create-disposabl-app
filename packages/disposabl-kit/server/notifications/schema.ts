import { defineTable } from "convex/server";
import { v, type Infer } from "convex/values";

const str = v.optional(v.string());
export const endpoint = v.union(
  v.object({
    platform: v.literal("ios"),
    token: v.string(),
    environment: v.union(v.literal("sandbox"), v.literal("production")),
  }),
  v.object({ platform: v.literal("android"), token: v.string() }),
  v.object({
    platform: v.literal("web"),
    endpoint: v.string(),
    keys: v.object({ auth: v.string(), p256dh: v.string() }),
  }),
);
export type Endpoint = Infer<typeof endpoint>;
export const content = v.object({
  title: v.string(),
  body: v.string(),
  subtitle: str,
  image: str,
  url: str,
  category: str,
  group: str,
  collapseId: str,
  sound: str,
  badge: v.optional(v.number()),
  priority: v.optional(v.union(v.literal("normal"), v.literal("high"))),
  data: v.optional(v.record(v.string(), v.string())),
  android: v.optional(
    v.object({
      channel: str,
      icon: str,
      color: str,
      sticky: v.optional(v.boolean()),
    }),
  ),
  ios: v.optional(
    v.object({
      interruption: v.optional(
        v.union(
          v.literal("passive"),
          v.literal("active"),
          v.literal("time-sensitive"),
        ),
      ),
      relevance: v.optional(v.number()),
    }),
  ),
  web: v.optional(
    v.object({
      icon: str,
      badge: str,
      requireInteraction: v.optional(v.boolean()),
      actions: v.optional(
        v.array(v.object({ title: v.string(), url: v.string() })),
      ),
    }),
  ),
});
export type Content = Infer<typeof content>;
export const result = v.object({
  status: v.union(
    v.literal("accepted"),
    v.literal("retry"),
    v.literal("failed"),
    v.literal("expired"),
  ),
  code: v.string(),
  providerId: str,
  retryAfterMs: v.optional(v.number()),
});
export type Result = Infer<typeof result>;
export const notificationTables = {
  notificationDevices: defineTable({
    owner: v.string(),
    installation: v.string(),
    fingerprint: v.string(),
    endpoint,
    updatedAt: v.number(),
    session: str,
  })
    .index("by_owner", ["owner", "updatedAt"])
    .index("by_installation", ["installation"])
    .index("by_fingerprint", ["fingerprint"]),
  notificationPreferences: defineTable({
    owner: v.string(),
    category: v.string(),
    enabled: v.boolean(),
  }).index("by_category", ["owner", "category"]),
  notifications: defineTable({
    owner: v.string(),
    dedupeKey: v.string(),
    content,
    sendAt: v.number(),
    expiresAt: v.number(),
    readAt: v.optional(v.number()),
    cancelled: v.boolean(),
    visible: v.boolean(),
  })
    .index("by_key", ["owner", "dedupeKey"])
    .index("by_inbox", ["owner", "cancelled", "visible", "sendAt"]),
  notificationDeliveries: defineTable({
    notificationId: v.id("notifications"),
    deviceId: v.id("notificationDevices"),
    state: v.union(
      v.object({
        kind: v.literal("queued"),
        dueAt: v.number(),
        attempt: v.number(),
        code: v.string(),
      }),
      v.object({
        kind: v.literal("sending"),
        deadlineAt: v.number(),
        attempt: v.number(),
      }),
      v.object({
        kind: v.literal("accepted"),
        at: v.number(),
        attempt: v.number(),
        code: v.string(),
        providerId: str,
      }),
      v.object({
        kind: v.literal("failed"),
        at: v.number(),
        attempt: v.number(),
        code: v.string(),
      }),
    ),
  })
    .index("by_notification", ["notificationId"])
    .index("by_state_dueAt", ["state.kind", "state.dueAt"])
    .index("by_state_deadlineAt", ["state.kind", "state.deadlineAt"]),
  notificationKeys: defineTable({
    publicKey: v.string(),
    privateKey: v.string(),
  }),
};

export const pushRequest = v.object({
  endpoint,
  content,
  expiresAt: v.number(),
  notificationId: v.string(),
  deliveryId: v.string(),
  attempt: v.number(),
});
export type PushRequest = Infer<typeof pushRequest>;
export const relayUrl = "https://www.disposabl.dev/api/notifications";
export const pushEnv = {
  PUSH_APNS_TEAM_ID: str,
  PUSH_APNS_KEY_ID: str,
  PUSH_APNS_PRIVATE_KEY: str,
  PUSH_APNS_ENVIRONMENT: str,
  PUSH_FCM_SERVICE_ACCOUNT: str,
};
