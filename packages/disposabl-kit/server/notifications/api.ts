import { getAuthUserId } from "@convex-dev/auth/server";
import {
  defineSchema, httpActionGeneric, makeFunctionReference, type DataModelFromSchemaDefinition,
  type FunctionReference, type GenericMutationCtx, type GenericQueryCtx, type RegisteredMutation, type RegisteredQuery,
} from "convex/server";
import { ConvexError, v, type GenericId, type GenericValidator, type Infer, type ObjectType, type PropertyValidators } from "convex/values";
import type { DisposablFeatures } from "../../features";
import { authTables } from "../auth/schema";
import { signFeedbackToken } from "../feedback/auth";
import { dec, sha256Base64Url, toBase64Url } from "../lib/encoding";
import { notificationDelivery } from "./machine";
import { validateContent, validateEndpoint } from "./message";
import {
  content, deliveryReceiptSource, endpoint, notificationTables, platformKind, relayUrl, result,
  type Content, type DeliveryReceiptSource, type PlatformKind,
} from "./schema";

type Builder<Kind extends "query" | "mutation", Vis extends "public" | "internal"> = <
  Args extends PropertyValidators, Returns extends GenericValidator,
>(def: { args: Args; returns: Returns; handler: (ctx: any, args: ObjectType<Args>) => Promise<Infer<Returns>> | Infer<Returns> }) =>
  Kind extends "query" ? RegisteredQuery<Vis, ObjectType<Args>, Promise<Infer<Returns>>> : RegisteredMutation<Vis, ObjectType<Args>, Promise<Infer<Returns>>>;

export type NotificationBuilders = {
  mutation: Builder<"mutation", "public">; internalMutation: Builder<"mutation", "internal">;
  query: Builder<"query", "public">; internalQuery: Builder<"query", "internal">;
};
export type NotificationsApiOptions = {
  builders: NotificationBuilders;
  features: Pick<DisposablFeatures, "notificationsEnabled">;
  auth?: { public: { getSession: FunctionReference<"query", "internal", { sessionId: string }, { userId: string } | null> } };
  stateMachine?: typeof notificationDelivery;
};

type NotifDataModel = DataModelFromSchemaDefinition<ReturnType<typeof defineSchema<{ users: typeof authTables.users } & typeof notificationTables>>>;
type QCtx = GenericQueryCtx<NotifDataModel>;
type MCtx = GenericMutationCtx<NotifDataModel>;
type SendArgs = {
  to: { userId: GenericId<"users"> } | { deviceId: GenericId<"notificationDevices"> };
  dedupeKey: string; content: Content; sendAt?: number; ttlSeconds?: number; platforms?: PlatformKind[];
};

const optStr = v.optional(v.string()), optNum = v.optional(v.number()), optBool = v.optional(v.boolean());
const installation = v.string(), notificationId = v.id("notifications");
const delivery = { id: v.id("notificationDeliveries"), attempt: v.number() };
const keysValidator = { publicKey: v.string(), privateKey: v.string() };
const sendBaseArgs = { dedupeKey: v.string(), content, sendAt: optNum, ttlSeconds: optNum, platforms: v.optional(v.array(platformKind)) };
const RECEIPT_GRACE_MS = 7 * 86400 * 1000;

const publishRef = makeFunctionReference<"mutation", { notificationId: GenericId<"notifications"> }, null>("notifications:publish");
const recordReceiptRef = makeFunctionReference<"mutation", { deliveryId: string; receiptToken: string; source: "web_push" | "ios_extension" }, boolean>("notifications:recordReceipt");
const purgeRef = makeFunctionReference<"mutation", { userId: GenericId<"users"> }, null>("notifications:purge");
const sendRef = makeFunctionReference<"mutation", SendArgs, GenericId<"notifications">>("notifications:send");

const statusCounts = v.object({
  total: v.number(), queued: v.number(), sending: v.number(), accepted: v.number(),
  failed: v.number(), delivered: v.number(), opened: v.number(),
});
const platformBreakdown = v.object({
  total: v.number(), accepted: v.number(), failed: v.number(), delivered: v.number(), opened: v.number(),
});

const statusResult = v.union(
  v.null(),
  v.object({
    notificationId, owner: v.string(), dedupeKey: v.string(), category: v.string(),
    status: v.union(
      v.literal("cancelled"), v.literal("scheduled"), v.literal("sending"), v.literal("delivered"),
      v.literal("accepted"), v.literal("partially_failed"), v.literal("failed"), v.literal("no_devices"),
    ),
    sendAt: v.number(), expiresAt: v.number(), cancelled: v.boolean(), readAt: optNum,
    firstAcceptedAt: optNum, firstDeliveredAt: optNum, firstOpenedAt: optNum,
    counts: statusCounts,
    deliveries: v.array(v.object({
      deliveryId: v.id("notificationDeliveries"), deviceId: v.id("notificationDevices"), platform: platformKind,
      state: v.union(v.literal("queued"), v.literal("sending"), v.literal("accepted"), v.literal("failed")),
      attempt: v.number(), code: v.string(), dueAt: optNum, acceptedAt: optNum, failedAt: optNum,
      providerId: optStr, deliveredAt: optNum, deliveredVia: v.optional(deliveryReceiptSource), openedAt: optNum, actionId: optStr,
    })),
  }),
);

const insightsResult = v.object({
  sampledNotifications: v.number(),
  truncated: v.boolean(),
  notifications: v.object({ total: v.number(), cancelled: v.number(), read: v.number() }),
  deliveries: statusCounts,
  byPlatform: v.object({ ios: platformBreakdown, android: platformBreakdown, web: platformBreakdown }),
  deliverySources: v.object({ web_push: v.number(), ios_extension: v.number(), foreground: v.number(), open: v.number() }),
  failureCodes: v.array(v.object({ code: v.string(), count: v.number() })),
  latencyMs: v.object({ acceptedAvg: optNum, deliveredAvg: optNum, openedAvg: optNum }),
});

const minTime = (prev: number | undefined, next: number | undefined) => (next === undefined ? prev : prev === undefined ? next : Math.min(prev, next));
const deviceByInstallation = (ctx: QCtx, hash: string) =>
  ctx.db.query("notificationDevices").withIndex("by_installation", (q) => q.eq("installation", hash)).unique();
const receiptByDelivery = (ctx: QCtx, deliveryId: GenericId<"notificationDeliveries">) =>
  ctx.db.query("notificationReceipts").withIndex("by_delivery", (q) => q.eq("deliveryId", deliveryId)).unique();
const preferenceFor = (ctx: QCtx, owner: string, category: string) =>
  ctx.db.query("notificationPreferences").withIndex("by_category", (q) => q.eq("owner", owner).eq("category", category)).unique();

async function findReceiptForCaller(ctx: QCtx, owner: string, hash: string, notifId: GenericId<"notifications">, rawDeliveryId?: string) {
  const normalized = rawDeliveryId ? ctx.db.normalizeId("notificationDeliveries", rawDeliveryId) : null;
  if (normalized) {
    const byDelivery = await receiptByDelivery(ctx, normalized);
    if (byDelivery && byDelivery.notificationId === notifId && byDelivery.owner === owner) return byDelivery;
  }
  const device = await deviceByInstallation(ctx, hash);
  return device?.owner === owner
    ? ctx.db.query("notificationReceipts").withIndex("by_notification_device", (q) => q.eq("notificationId", notifId).eq("deviceId", device._id)).unique()
    : null;
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const len = request.headers.get("content-length");
  if (len !== null && (!/^\d+$/.test(len.trim()) || Number(len) > maxBytes)) return null;
  if (!request.body) return "";
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      total += next.value.byteLength;
      if (total > maxBytes) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const merged = new Uint8Array(total);
  for (let i = 0, off = 0; i < chunks.length; off += chunks[i++].byteLength) merged.set(chunks[i], off);
  return dec.decode(merged);
}

export function notificationReceipt(features: { notificationsEnabled?: boolean }) {
  return httpActionGeneric(async (ctx, request): Promise<Response> => {
    if (!features.notificationsEnabled) return new Response(null, { status: 404 });
    const raw = await readBoundedText(request, 1024);
    if (raw === null) return new Response(null, { status: 413 });
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
    const { deliveryId, receiptToken, source } = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    if (typeof deliveryId !== "string" || !deliveryId || deliveryId.length > 64 || typeof receiptToken !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(receiptToken) || (source !== "web_push" && source !== "ios_extension")) {
      return new Response(null, { status: 400 });
    }
    const accepted = await ctx.runMutation(recordReceiptRef, { deliveryId, receiptToken, source });
    return new Response(null, { status: accepted ? 204 : 401, headers: { "Cache-Control": "no-store" } });
  });
}

export function notificationsApi({ builders, features, auth, stateMachine = notificationDelivery }: NotificationsApiOptions) {
  const { mutation, internalMutation, query, internalQuery } = builders;
  const identity = async (ctx: QCtx, secret: string) => {
    if (!features.notificationsEnabled || !/^[\w-]{32,128}$/.test(secret)) throw new ConvexError("Notifications unavailable.");
    const key = await sha256Base64Url(secret), user = await getAuthUserId(ctx);
    return { owner: user ?? "guest:" + key, installation: key, session: user ? (await ctx.auth.getUserIdentity())?.subject : undefined };
  };
  const ownedNotification = async (ctx: QCtx, secret: string, id: GenericId<"notifications">) => {
    const who = await identity(ctx, secret), row = await ctx.db.get("notifications", id);
    return row?.owner === who.owner ? { who, row } : null;
  };

  return {
    register: mutation({
      args: { installation, endpoint, refreshOnly: optBool }, returns: v.id("notificationDevices"),
      handler: async (ctx: MCtx, args) => {
        const who = await identity(ctx, args.installation);
        validateEndpoint(args.endpoint);
        const e = args.endpoint, fingerprint = await sha256Base64Url(e.platform === "web" ? e.endpoint : e.platform + ":" + e.token);
        const record = { ...who, endpoint: e, fingerprint, updatedAt: Date.now() }, previous = await deviceByInstallation(ctx, who.installation);
        // A token refresh finishing after opt-out or account switch must never recreate or transfer a subscription.
        if (args.refreshOnly && (previous?.owner !== who.owner || previous.session !== who.session)) throw new ConvexError("Subscription changed. Enable notifications again.");
        const duplicate = await ctx.db.query("notificationDevices").withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint)).unique();
        if (duplicate && duplicate._id !== previous?._id) await ctx.db.delete("notificationDevices", duplicate._id);
        if (previous?.owner === who.owner) { await ctx.db.replace("notificationDevices", previous._id, record); return previous._id; }
        if (previous) await ctx.db.delete("notificationDevices", previous._id);
        const devices = await ctx.db.query("notificationDevices").withIndex("by_owner", (q) => q.eq("owner", who.owner)).order("desc").take(32);
        if (devices.length === 32) await ctx.db.delete("notificationDevices", devices[31]._id);
        return ctx.db.insert("notificationDevices", record);
      },
    }),
    unregister: mutation({
      args: { installation }, returns: v.null(),
      handler: async (ctx: MCtx, args) => {
        const row = await deviceByInstallation(ctx, (await identity(ctx, args.installation)).installation);
        if (row) await ctx.db.delete("notificationDevices", row._id);
        return null;
      },
    }),
    preference: mutation({
      args: { installation, category: v.string(), enabled: v.boolean() }, returns: v.null(),
      handler: async (ctx: MCtx, { installation: secret, category, enabled }) => {
        const { owner } = await identity(ctx, secret);
        if (!category || category.length > 100) throw new ConvexError("Invalid category.");
        const row = await preferenceFor(ctx, owner, category);
        if (row) await ctx.db.patch("notificationPreferences", row._id, { enabled });
        else await ctx.db.insert("notificationPreferences", { owner, category, enabled });
        return null;
      },
    }),
    // Invoke from an authorized domain mutation. Never expose arbitrary recipients to clients.
    send: internalMutation({
      args: { to: v.union(v.object({ userId: v.id("users") }), v.object({ deviceId: v.id("notificationDevices") })), ...sendBaseArgs },
      returns: notificationId,
      handler: async (ctx: MCtx, { to, dedupeKey, content: body, sendAt = Date.now(), ttlSeconds = 86400, platforms }) => {
        if (!features.notificationsEnabled) throw new ConvexError("Enable notifications in disposabl.json.");
        validateContent(body);
        if (
          !dedupeKey.trim() || dedupeKey.length > 200 || !Number.isSafeInteger(sendAt) ||
          !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 2419200 || !Number.isSafeInteger(sendAt + ttlSeconds * 1000)
        ) throw new ConvexError("Invalid notification key, schedule or TTL.");
        const target = "deviceId" in to ? await ctx.db.get("notificationDevices", to.deviceId) : null;
        const owner = "userId" in to ? to.userId : target?.owner;
        if (!owner || ("userId" in to && !(await ctx.db.get("users", to.userId)))) throw new ConvexError("Unknown notification recipient.");
        const prior = await ctx.db.query("notifications").withIndex("by_key", (q) => q.eq("owner", owner).eq("dedupeKey", dedupeKey)).unique();
        if (prior) return prior._id;
        const devices = target ? [target] : await ctx.db.query("notificationDevices").withIndex("by_owner", (q) => q.eq("owner", owner)).order("desc").take(32);
        const id = await ctx.db.insert("notifications", { owner, dedupeKey, content: body, sendAt, expiresAt: sendAt + ttlSeconds * 1000, cancelled: false, visible: sendAt <= Date.now() });
        if (sendAt > Date.now()) await ctx.scheduler.runAt(sendAt, publishRef, { notificationId: id });
        for (const device of devices) {
          if (!platforms || platforms.includes(device.endpoint.platform))
            await stateMachine.create(ctx as any, { deviceId: device._id, notificationId: id, platform: device.endpoint.platform }, { type: "QUEUE", dueAt: sendAt });
        }
        return id;
      },
    }),
    sendMany: internalMutation({
      args: { users: v.array(v.id("users")), ...sendBaseArgs }, returns: v.array(notificationId),
      handler: async (ctx: MCtx, { users, ...args }): Promise<GenericId<"notifications">[]> => {
        const recipients = new Set(users);
        if (!recipients.size || recipients.size > 20) throw new ConvexError("Send to 1–20 users per batch.");
        const ids: GenericId<"notifications">[] = [];
        for (const userId of recipients) ids.push(await ctx.runMutation(sendRef, { ...args, to: { userId } }));
        return ids;
      },
    }),
    publish: internalMutation({
      args: { notificationId }, returns: v.null(),
      handler: async (ctx: MCtx, { notificationId: id }) => {
        const n = await ctx.db.get("notifications", id);
        if (n && !n.cancelled) await ctx.db.patch("notifications", id, { visible: true });
        return null;
      },
    }),
    cancel: internalMutation({
      args: { notificationId }, returns: v.null(),
      handler: async (ctx: MCtx, args) => { await ctx.db.patch("notifications", args.notificationId, { cancelled: true }); return null; },
    }),
    inbox: query({
      args: { installation }, returns: v.array(v.object({ id: notificationId, content, sendAt: v.number(), readAt: optNum })),
      handler: async (ctx: QCtx, args) => {
        const { owner } = await identity(ctx, args.installation);
        return (await ctx.db.query("notifications").withIndex("by_inbox", (q) => q.eq("owner", owner).eq("cancelled", false).eq("visible", true)).order("desc").take(50))
          .map(({ _id: id, content: body, sendAt, readAt }) => ({ id, content: body, sendAt, readAt }));
      },
    }),
    confirmDelivery: mutation({
      args: { installation, notificationId, deliveryId: optStr }, returns: v.null(),
      handler: async (ctx: MCtx, args) => {
        const found = await ownedNotification(ctx, args.installation, args.notificationId);
        const receipt = found && await findReceiptForCaller(ctx, found.who.owner, found.who.installation, found.row._id, args.deliveryId);
        if (receipt && !receipt.deliveredAt) await ctx.db.patch("notificationReceipts", receipt._id, { deliveredAt: Date.now(), deliveredVia: "foreground" });
        return null;
      },
    }),
    markRead: mutation({
      args: { installation, notificationId, deliveryId: optStr, actionId: optStr, opened: optBool }, returns: v.null(),
      handler: async (ctx: MCtx, args) => {
        const found = await ownedNotification(ctx, args.installation, args.notificationId);
        if (!found) return null;
        const { who, row } = found, now = Date.now();
        if (!row.readAt && row.sendAt <= now) await ctx.db.patch("notifications", row._id, { readAt: now });
        if (args.opened || args.deliveryId !== undefined || args.actionId !== undefined) {
          const receipt = await findReceiptForCaller(ctx, who.owner, who.installation, row._id, args.deliveryId);
          if (receipt) {
            const actionId = args.actionId?.trim().slice(0, 64) || undefined;
            const patch: { openedAt?: number; deliveredAt?: number; deliveredVia?: DeliveryReceiptSource; actionId?: string } = {
              ...(!receipt.openedAt ? { openedAt: now } : {}),
              ...(!receipt.deliveredAt ? { deliveredAt: now, deliveredVia: "open" as const } : {}),
              ...(actionId && !receipt.actionId ? { actionId } : {}),
            };
            if (Object.keys(patch).length) await ctx.db.patch("notificationReceipts", receipt._id, patch);
          }
        }
        return null;
      },
    }),
    recordReceipt: internalMutation({
      args: { deliveryId: v.string(), receiptToken: v.string(), source: v.union(v.literal("web_push"), v.literal("ios_extension")) }, returns: v.boolean(),
      handler: async (ctx: MCtx, { deliveryId, receiptToken, source }) => {
        const normalized = features.notificationsEnabled ? ctx.db.normalizeId("notificationDeliveries", deliveryId) : null;
        const receipt = normalized ? await receiptByDelivery(ctx, normalized) : null;
        if (!receipt || !receipt.tokenHashes.includes(await sha256Base64Url(receiptToken))) return false;
        const notification = await ctx.db.get("notifications", receipt.notificationId), now = Date.now();
        if (!notification || now > notification.expiresAt + RECEIPT_GRACE_MS) return false;
        if (!receipt.deliveredAt) await ctx.db.patch("notificationReceipts", receipt._id, { deliveredAt: now, deliveredVia: source });
        return true;
      },
    }),
    receipt: notificationReceipt(features),
    prepare: internalMutation({
      args: delivery,
      returns: v.union(v.null(), v.object({ code: v.string() }), v.object({ endpoint, fingerprint: v.string(), content, notificationId, expiresAt: v.number(), receiptToken: v.string() })),
      handler: async (ctx: MCtx, { id, attempt }) => {
        const row = await ctx.db.get("notificationDeliveries", id);
        if (row?.state.kind !== "sending" || row.state.attempt !== attempt) return null;
        const [n, d] = await Promise.all([ctx.db.get("notifications", row.notificationId), ctx.db.get("notificationDevices", row.deviceId)]);
        if (!features.notificationsEnabled || !n || n.cancelled) return { code: "cancelled" };
        if (n.expiresAt <= Date.now()) return { code: "ttl_expired" };
        if (!d || d.owner !== n.owner || (d.session && (!auth || (await ctx.runQuery(auth.public.getSession, { sessionId: d.session }))?.userId !== d.owner))) return { code: "signed_out" };
        if ((await preferenceFor(ctx, n.owner, n.content.category ?? "default"))?.enabled === false) return { code: "opted_out" };
        const receiptToken = toBase64Url(crypto.getRandomValues(new Uint8Array(18))), tokenHash = await sha256Base64Url(receiptToken);
        const existing = await receiptByDelivery(ctx, row._id);
        if (existing) await ctx.db.patch("notificationReceipts", existing._id, { tokenHashes: existing.tokenHashes.includes(tokenHash) ? existing.tokenHashes : [...existing.tokenHashes.slice(-5), tokenHash] });
        else await ctx.db.insert("notificationReceipts", { notificationId: n._id, deliveryId: row._id, deviceId: d._id, owner: n.owner, platform: row.platform, tokenHashes: [tokenHash] });
        return { endpoint: d.endpoint, fingerprint: d.fingerprint, content: n.content, notificationId: n._id, expiresAt: n.expiresAt, receiptToken };
      },
    }),
    finish: internalMutation({
      args: { ...delivery, result, fingerprint: optStr }, returns: v.null(),
      handler: async (ctx: MCtx, { id, attempt, result: outcome, fingerprint }) => {
        const row = await ctx.db.get("notificationDeliveries", id);
        if (row?.state.kind !== "sending" || row.state.attempt !== attempt) return null;
        if (outcome.status === "expired") {
          const device = await ctx.db.get("notificationDevices", row.deviceId);
          if (device && device.fingerprint === fingerprint) await ctx.db.delete("notificationDevices", device._id);
        }
        await stateMachine.send(ctx as any, id, { type: "RESULT", attempt, result: outcome });
        return null;
      },
    }),
    sign: internalMutation({ args: { reportId: v.string(), body: v.string() }, returns: v.string(), handler: (_, args) => signFeedbackToken({ ...args, audience: relayUrl }) }),
    ensureKeys: internalMutation({
      args: keysValidator, returns: v.string(),
      handler: async (ctx: MCtx, pair) => {
        const current = await ctx.db.query("notificationKeys").unique();
        if (current) return current.publicKey;
        await ctx.db.insert("notificationKeys", pair);
        return pair.publicKey;
      },
    }),
    webKeys: internalQuery({
      args: {}, returns: v.union(v.null(), v.object(keysValidator)),
      handler: async (ctx: QCtx) => {
        const pair = await ctx.db.query("notificationKeys").unique();
        return pair ? { publicKey: pair.publicKey, privateKey: pair.privateKey } : null;
      },
    }),
    purge: internalMutation({
      args: { userId: v.id("users") }, returns: v.null(),
      handler: async (ctx: MCtx, { userId }): Promise<null> => {
        const [devices, prefs, receipts, batch] = await Promise.all([
          ctx.db.query("notificationDevices").withIndex("by_owner", (q) => q.eq("owner", userId)).take(100),
          ctx.db.query("notificationPreferences").withIndex("by_category", (q) => q.eq("owner", userId)).take(100),
          ctx.db.query("notificationReceipts").withIndex("by_owner", (q) => q.eq("owner", userId)).take(100),
          ctx.db.query("notifications").withIndex("by_key", (q) => q.eq("owner", userId)).take(10),
        ]);
        for (const d of devices) await ctx.db.delete("notificationDevices", d._id);
        for (const p of prefs) await ctx.db.delete("notificationPreferences", p._id);
        for (const r of receipts) await ctx.db.delete("notificationReceipts", r._id);
        for (const n of batch) {
          for (const rec of await ctx.db.query("notificationReceipts").withIndex("by_notification_device", (q) => q.eq("notificationId", n._id)).collect()) await ctx.db.delete("notificationReceipts", rec._id);
          for (const row of await ctx.db.query("notificationDeliveries").withIndex("by_notification", (q) => q.eq("notificationId", n._id)).collect()) await stateMachine.purge(ctx as any, row._id, { force: true });
          await ctx.db.delete("notifications", n._id);
        }
        if (batch.length === 10 || prefs.length === 100 || devices.length === 100 || receipts.length === 100) await ctx.scheduler.runAfter(0, purgeRef, { userId });
        return null;
      },
    }),
    status: internalQuery({
      args: { notificationId }, returns: statusResult,
      handler: async (ctx: QCtx, args) => {
        const n = await ctx.db.get("notifications", args.notificationId);
        if (!n) return null;
        const [deliveries, receipts] = await Promise.all([
          ctx.db.query("notificationDeliveries").withIndex("by_notification", (q) => q.eq("notificationId", n._id)).collect(),
          ctx.db.query("notificationReceipts").withIndex("by_notification_device", (q) => q.eq("notificationId", n._id)).collect(),
        ]);
        const receiptById = new Map(receipts.map((r) => [r.deliveryId, r]));
        const counts = { total: deliveries.length, queued: 0, sending: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 };
        let firstAcceptedAt: number | undefined, firstDeliveredAt: number | undefined, firstOpenedAt: number | undefined;
        const items = deliveries.map((d) => {
          const r = receiptById.get(d._id), s = d.state;
          counts[s.kind]++;
          if (r?.deliveredAt !== undefined) { counts.delivered++; firstDeliveredAt = minTime(firstDeliveredAt, r.deliveredAt); }
          if (r?.openedAt !== undefined) { counts.opened++; firstOpenedAt = minTime(firstOpenedAt, r.openedAt); }
          if (s.kind === "accepted") firstAcceptedAt = minTime(firstAcceptedAt, s.at);
          return {
            deliveryId: d._id, deviceId: d.deviceId, platform: d.platform, state: s.kind, attempt: s.attempt, code: "code" in s ? s.code : "sending",
            ...(s.kind === "queued" ? { dueAt: s.dueAt } : s.kind === "accepted" ? { acceptedAt: s.at, ...(s.providerId ? { providerId: s.providerId } : {}) } : s.kind === "failed" ? { failedAt: s.at } : {}),
            ...(r?.deliveredAt !== undefined ? { deliveredAt: r.deliveredAt } : {}), ...(r?.deliveredVia !== undefined ? { deliveredVia: r.deliveredVia } : {}),
            ...(r?.openedAt !== undefined ? { openedAt: r.openedAt } : {}), ...(r?.actionId !== undefined ? { actionId: r.actionId } : {}),
          };
        });
        const summary = n.cancelled ? ("cancelled" as const) : !counts.total ? ("no_devices" as const) : counts.sending ? ("sending" as const)
          : counts.queued ? (counts.accepted || counts.failed ? ("sending" as const) : ("scheduled" as const))
          : !counts.failed ? (counts.delivered ? ("delivered" as const) : ("accepted" as const)) : counts.accepted ? ("partially_failed" as const) : ("failed" as const);
        return {
          notificationId: n._id, owner: n.owner, dedupeKey: n.dedupeKey, category: n.content.category ?? "default", status: summary,
          sendAt: n.sendAt, expiresAt: n.expiresAt, cancelled: n.cancelled, counts, deliveries: items,
          ...(n.readAt !== undefined ? { readAt: n.readAt } : {}), ...(firstAcceptedAt !== undefined ? { firstAcceptedAt } : {}),
          ...(firstDeliveredAt !== undefined ? { firstDeliveredAt } : {}), ...(firstOpenedAt !== undefined ? { firstOpenedAt } : {}),
        };
      },
    }),
    // Bounded analytics rollup over recent notifications (pure DB query; pass explicit since/until bounds).
    insights: internalQuery({
      args: { since: optNum, until: optNum, category: optStr, limit: optNum }, returns: insightsResult,
      handler: async (ctx: QCtx, { since, until, category, limit }) => {
        const capped = Math.min(Math.max(1, Math.floor(limit ?? 50)), 100);
        const scanned = await ctx.db
          .query("notifications")
          .withIndex("by_creation_time", (q) => {
            const lower = since !== undefined ? q.gte("_creationTime", since) : q;
            return until !== undefined ? lower.lte("_creationTime", until) : lower;
          })
          .order("desc")
          .take(capped + 1);
        const truncated = scanned.length > capped;
        const rows = scanned.slice(0, capped);
        const matched = category !== undefined ? rows.filter((n) => (n.content.category ?? "default") === category) : rows;
        const notifications = { total: matched.length, cancelled: 0, read: 0 };
        const deliveries = { total: 0, queued: 0, sending: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 };
        const byPlatform: Record<PlatformKind, { total: number; accepted: number; failed: number; delivered: number; opened: number }> = {
          ios: { total: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 },
          android: { total: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 },
          web: { total: 0, accepted: 0, failed: 0, delivered: 0, opened: 0 },
        };
        const deliverySources: Record<DeliveryReceiptSource, number> = { web_push: 0, ios_extension: 0, foreground: 0, open: 0 };
        const failureCounts = new Map<string, number>();
        let acceptedSum = 0, acceptedSamples = 0, deliveredSum = 0, deliveredSamples = 0, openedSum = 0, openedSamples = 0;

        for (const n of matched) {
          if (n.cancelled) notifications.cancelled++;
          if (n.readAt !== undefined) notifications.read++;
          const [nDeliveries, nReceipts] = await Promise.all([
            ctx.db.query("notificationDeliveries").withIndex("by_notification", (q) => q.eq("notificationId", n._id)).collect(),
            ctx.db.query("notificationReceipts").withIndex("by_notification_device", (q) => q.eq("notificationId", n._id)).collect(),
          ]);
          const byDelivery = new Map(nReceipts.map((r) => [r.deliveryId, r]));
          for (const d of nDeliveries) {
            const p = byPlatform[d.platform], r = byDelivery.get(d._id);
            deliveries.total++; p.total++; deliveries[d.state.kind]++;
            if (d.state.kind === "accepted") {
              p.accepted++;
              if (d.state.at >= n.sendAt) { acceptedSum += d.state.at - n.sendAt; acceptedSamples++; }
            } else if (d.state.kind === "failed") {
              p.failed++;
              failureCounts.set(d.state.code, (failureCounts.get(d.state.code) ?? 0) + 1);
            }
            if (r?.deliveredAt !== undefined) {
              deliveries.delivered++; p.delivered++;
              if (r.deliveredVia) deliverySources[r.deliveredVia]++;
              // Exclude open-inferred fallbacks so human time-to-open never distorts device delivery speed.
              if (r.deliveredVia !== "open" && d.state.kind === "accepted" && r.deliveredAt >= d.state.at) {
                deliveredSum += r.deliveredAt - d.state.at; deliveredSamples++;
              }
            }
            if (r?.openedAt !== undefined) {
              deliveries.opened++; p.opened++;
              const base = r.deliveredVia !== "open" && r.deliveredAt !== undefined ? r.deliveredAt : d.state.kind === "accepted" ? d.state.at : undefined;
              if (base !== undefined && r.openedAt >= base) { openedSum += r.openedAt - base; openedSamples++; }
            }
          }
        }
        const failureCodes = [...failureCounts.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
        return {
          sampledNotifications: matched.length, truncated, notifications, deliveries, byPlatform, deliverySources, failureCodes,
          latencyMs: {
            ...(acceptedSamples ? { acceptedAvg: Math.round(acceptedSum / acceptedSamples) } : {}),
            ...(deliveredSamples ? { deliveredAvg: Math.round(deliveredSum / deliveredSamples) } : {}),
            ...(openedSamples ? { openedAvg: Math.round(openedSum / openedSamples) } : {}),
          },
        };
      },
    }),
    registered: query({
      args: { installation }, returns: v.boolean(),
      handler: async (ctx: QCtx, args) => {
        const who = await identity(ctx, args.installation), d = await deviceByInstallation(ctx, who.installation);
        return d?.owner === who.owner && d.session === who.session;
      },
    }),
  };
}
