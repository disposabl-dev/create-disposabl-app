import { getAuthUserId } from "@convex-dev/auth/server";
import {
  sha256Base64Url,
  signFeedbackToken,
} from "@disposabl/kit/server/feedback";
import { notificationDelivery } from "@disposabl/kit/server/notifications/machine";
import {
  validateContent,
  validateEndpoint,
} from "@disposabl/kit/server/notifications/message";
import {
  content,
  endpoint,
  result,
  relayUrl,
} from "@disposabl/kit/server/notifications/schema";
import { v, ConvexError } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery, mutation, query } from "./functions";
import { features } from "./features";

const installation = v.string();
const notificationId = v.id("notifications");
const delivery = { id: v.id("notificationDeliveries"), attempt: v.number() };
const platformsFilter = v.optional(
  v.array(v.union(v.literal("ios"), v.literal("android"), v.literal("web"))),
);

async function identity(ctx: QueryCtx, secret: string) {
  if (!features.notificationsEnabled || !/^[\w-]{32,128}$/.test(secret))
    throw new ConvexError("Notifications unavailable.");
  const key = await sha256Base64Url(secret);
  const user = await getAuthUserId(ctx);
  return {
    owner: user ?? "guest:" + key,
    installation: key,
    session: user ? (await ctx.auth.getUserIdentity())?.subject : undefined,
  };
}

export const register = mutation({
  args: { installation, endpoint, refreshOnly: v.optional(v.boolean()) },
  returns: v.id("notificationDevices"),
  handler: async (ctx, args) => {
    const who = await identity(ctx, args.installation);
    validateEndpoint(args.endpoint);
    const e = args.endpoint;
    const fingerprint = await sha256Base64Url(
      e.platform === "web" ? e.endpoint : e.platform + ":" + e.token,
    );
    const record = { ...who, endpoint: e, fingerprint, updatedAt: Date.now() };
    const previous = await ctx.db
      .query("notificationDevices")
      .withIndex("by_installation", (q) =>
        q.eq("installation", who.installation),
      )
      .unique();
    // A token refresh that finishes after opt-out or account switch must never
    // recreate a subscription or transfer it to a new owner.
    if (
      args.refreshOnly &&
      (previous?.owner !== who.owner || previous.session !== who.session)
    )
      throw new ConvexError(
        "Subscription changed. Enable notifications again.",
      );
    const duplicate = await ctx.db
      .query("notificationDevices")
      .withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint))
      .unique();
    if (duplicate && duplicate._id !== previous?._id)
      await ctx.db.delete("notificationDevices", duplicate._id);
    if (previous && previous.owner === who.owner) {
      await ctx.db.replace("notificationDevices", previous._id, record);
      return previous._id;
    }
    if (previous) await ctx.db.delete("notificationDevices", previous._id);
    const devices = await ctx.db
      .query("notificationDevices")
      .withIndex("by_owner", (q) => q.eq("owner", who.owner))
      .order("desc")
      .take(32);
    if (devices.length === 32)
      await ctx.db.delete("notificationDevices", devices[31]._id);
    return ctx.db.insert("notificationDevices", record);
  },
});

export const unregister = mutation({
  args: { installation },
  returns: v.null(),
  handler: async (ctx, args) => {
    const who = await identity(ctx, args.installation);
    const row = await ctx.db
      .query("notificationDevices")
      .withIndex("by_installation", (q) =>
        q.eq("installation", who.installation),
      )
      .unique();
    if (row) await ctx.db.delete("notificationDevices", row._id);
    return null;
  },
});

export const preference = mutation({
  args: { installation, category: v.string(), enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { installation, category, enabled }) => {
    const { owner } = await identity(ctx, installation);
    if (!category || category.length > 100)
      throw new ConvexError("Invalid category.");
    const row = await preferenceFor(ctx, owner, category);
    if (row)
      await ctx.db.patch("notificationPreferences", row._id, { enabled });
    else
      await ctx.db.insert("notificationPreferences", {
        owner,
        category,
        enabled,
      });
    return null;
  },
});
const preferenceFor = (ctx: QueryCtx, owner: string, category: string) =>
  ctx.db
    .query("notificationPreferences")
    .withIndex("by_category", (q) =>
      q.eq("owner", owner).eq("category", category),
    )
    .unique();

// Invoke from an authorized domain mutation. Never expose arbitrary recipients to clients.
export const send = internalMutation({
  args: {
    to: v.union(
      v.object({ userId: v.id("users") }),
      v.object({ deviceId: v.id("notificationDevices") }),
    ),
    dedupeKey: v.string(),
    content,
    sendAt: v.optional(v.number()),
    ttlSeconds: v.optional(v.number()),
    platforms: platformsFilter,
  },
  returns: notificationId,
  handler: async (
    ctx,
    {
      to,
      dedupeKey,
      content,
      sendAt = Date.now(),
      ttlSeconds = 86400,
      platforms,
    },
  ) => {
    if (!features.notificationsEnabled)
      throw new ConvexError("Enable notifications in disposabl.json.");
    validateContent(content);
    if (
      !dedupeKey.trim() ||
      dedupeKey.length > 200 ||
      !Number.isSafeInteger(sendAt) ||
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds < 1 ||
      ttlSeconds > 2419200 ||
      !Number.isSafeInteger(sendAt + ttlSeconds * 1000)
    )
      throw new ConvexError("Invalid notification key, schedule or TTL.");
    const target =
      "deviceId" in to
        ? await ctx.db.get("notificationDevices", to.deviceId)
        : null;
    const owner = "userId" in to ? to.userId : target?.owner;
    if (!owner || ("userId" in to && !(await ctx.db.get("users", to.userId))))
      throw new ConvexError("Unknown notification recipient.");
    const prior = await ctx.db
      .query("notifications")
      .withIndex("by_key", (q) =>
        q.eq("owner", owner).eq("dedupeKey", dedupeKey),
      )
      .unique();
    if (prior) return prior._id;
    const devices = target
      ? [target]
      : await ctx.db
          .query("notificationDevices")
          .withIndex("by_owner", (q) => q.eq("owner", owner))
          .order("desc")
          .take(32);
    const id = await ctx.db.insert("notifications", {
      owner,
      dedupeKey,
      content,
      sendAt,
      expiresAt: sendAt + ttlSeconds * 1000,
      cancelled: false,
      visible: sendAt <= Date.now(),
    });
    if (sendAt > Date.now())
      await ctx.scheduler.runAt(sendAt, internal.notifications.publish, {
        notificationId: id,
      });
    for (const device of devices) {
      if (!platforms || platforms.includes(device.endpoint.platform)) {
        await notificationDelivery.create(
          ctx,
          { deviceId: device._id, notificationId: id },
          { type: "QUEUE", dueAt: sendAt },
        );
      }
    }
    return id;
  },
});

export const publish = internalMutation({
  args: { notificationId },
  returns: v.null(),
  handler: async (ctx, { notificationId }) => {
    const n = await ctx.db.get("notifications", notificationId);
    if (n && !n.cancelled)
      await ctx.db.patch("notifications", notificationId, { visible: true });
    return null;
  },
});

export const cancel = internalMutation({
  args: { notificationId },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("notifications", args.notificationId, {
      cancelled: true,
    });
    return null;
  },
});

export const inbox = query({
  args: { installation },
  returns: v.array(
    v.object({
      id: notificationId,
      content,
      sendAt: v.number(),
      readAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const { owner } = await identity(ctx, args.installation);
    return (
      await ctx.db
        .query("notifications")
        .withIndex("by_inbox", (q) =>
          q.eq("owner", owner).eq("cancelled", false).eq("visible", true),
        )
        .order("desc")
        .take(50)
    ).map(({ _id: id, content, sendAt, readAt }) => ({
      id,
      content,
      sendAt,
      readAt,
    }));
  },
});

export const markRead = mutation({
  args: { installation, notificationId },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { owner } = await identity(ctx, args.installation);
    const row = await ctx.db.get("notifications", args.notificationId);
    if (row?.owner === owner && !row.readAt && row.sendAt <= Date.now())
      await ctx.db.patch("notifications", row._id, { readAt: Date.now() });
    return null;
  },
});

export const prepare = internalMutation({
  args: delivery,
  returns: v.union(
    v.null(),
    v.object({ code: v.string() }),
    v.object({
      endpoint,
      fingerprint: v.string(),
      content,
      notificationId,
      expiresAt: v.number(),
    }),
  ),
  handler: async (ctx, { id, attempt }) => {
    const row = await ctx.db.get("notificationDeliveries", id);
    if (row?.state.kind !== "sending" || row.state.attempt !== attempt)
      return null;
    const n = await ctx.db.get("notifications", row.notificationId);
    const d = await ctx.db.get("notificationDevices", row.deviceId);
    if (!features.notificationsEnabled || !n || n.cancelled)
      return { code: "cancelled" };
    if (n.expiresAt <= Date.now()) return { code: "ttl_expired" };
    if (
      !d ||
      d.owner !== n.owner ||
      (d.session &&
        (
          await ctx.runQuery(components.auth.public.getSession, {
            sessionId: d.session,
          })
        )?.userId !== d.owner)
    )
      return { code: "signed_out" };
    if (
      (await preferenceFor(ctx, n.owner, n.content.category ?? "default"))
        ?.enabled === false
    )
      return { code: "opted_out" };
    return {
      endpoint: d.endpoint,
      fingerprint: d.fingerprint,
      content: n.content,
      notificationId: n._id,
      expiresAt: n.expiresAt,
    };
  },
});

export const finish = internalMutation({
  args: { ...delivery, result, fingerprint: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { id, attempt, result, fingerprint }) => {
    const row = await ctx.db.get("notificationDeliveries", id);
    if (row?.state.kind !== "sending" || row.state.attempt !== attempt)
      return null;
    if (result.status === "expired") {
      const device = await ctx.db.get("notificationDevices", row.deviceId);
      if (device && device.fingerprint === fingerprint)
        await ctx.db.delete("notificationDevices", device._id);
    }
    await notificationDelivery.send(ctx, id, {
      type: "RESULT",
      attempt,
      result,
    });
    return null;
  },
});

export const sign = internalMutation({
  args: { reportId: v.string(), body: v.string() },
  returns: v.string(),
  handler: (_, args) => signFeedbackToken({ ...args, audience: relayUrl }),
});

const keys = { publicKey: v.string(), privateKey: v.string() };
export const ensureKeys = internalMutation({
  args: keys,
  returns: v.string(),
  handler: async (ctx, pair) => {
    const current = await ctx.db.query("notificationKeys").unique();
    if (current) return current.publicKey;
    await ctx.db.insert("notificationKeys", pair);
    return pair.publicKey;
  },
});
export const webKeys = internalQuery({
  args: {},
  returns: v.union(v.null(), v.object(keys)),
  handler: async (ctx) => {
    const pair = await ctx.db.query("notificationKeys").unique();
    return pair
      ? { publicKey: pair.publicKey, privateKey: pair.privateKey }
      : null;
  },
});

export const purge = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }): Promise<null> => {
    const devices = await ctx.db
      .query("notificationDevices")
      .withIndex("by_owner", (q) => q.eq("owner", userId))
      .take(100);
    const prefs = await ctx.db
      .query("notificationPreferences")
      .withIndex("by_category", (q) => q.eq("owner", userId))
      .take(100);
    for (const d of devices) await ctx.db.delete("notificationDevices", d._id);
    for (const p of prefs)
      await ctx.db.delete("notificationPreferences", p._id);
    const batch = await ctx.db
      .query("notifications")
      .withIndex("by_key", (q) => q.eq("owner", userId))
      .take(10);
    for (const n of batch) {
      for (const row of await ctx.db
        .query("notificationDeliveries")
        .withIndex("by_notification", (q) => q.eq("notificationId", n._id))
        .collect())
        await notificationDelivery.purge(ctx, row._id, { force: true });
      await ctx.db.delete("notifications", n._id);
    }
    if (batch.length === 10 || prefs.length === 100 || devices.length === 100)
      await ctx.scheduler.runAfter(0, internal.notifications.purge, { userId });
    return null;
  },
});

export const registered = query({
  args: { installation },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const who = await identity(ctx, args.installation);
    const d = await ctx.db
      .query("notificationDevices")
      .withIndex("by_installation", (q) =>
        q.eq("installation", who.installation),
      )
      .unique();
    return d?.owner === who.owner && d.session === who.session;
  },
});

// A bounded server-side fan-out. A larger audience can be paged by the caller
// with the same dedupe key, including when resuming an interrupted campaign.
export const sendMany = internalMutation({
  args: {
    users: v.array(v.id("users")),
    dedupeKey: v.string(),
    content,
    sendAt: v.optional(v.number()),
    ttlSeconds: v.optional(v.number()),
    platforms: platformsFilter,
  },
  returns: v.array(notificationId),
  handler: async (ctx, { users, ...args }): Promise<Id<"notifications">[]> => {
    const recipients = new Set(users);
    if (!recipients.size || recipients.size > 20)
      throw new ConvexError("Send to 1–20 users per batch.");
    const ids = [];
    for (const userId of recipients)
      ids.push(
        await ctx.runMutation(internal.notifications.send, {
          ...args,
          to: { userId },
        }),
      );
    return ids;
  },
});
