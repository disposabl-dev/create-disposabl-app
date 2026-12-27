"use node";
import {
  deliver,
  generateVAPIDKeys,
} from "@disposabl/kit/server/notifications/transport";
import {
  notificationReceiptPath,
  type Result,
} from "@disposabl/kit/server/notifications/schema";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { action, env, internalAction } from "./_generated/server";
import { features } from "./features";

export const webKey = action({
  args: {},
  returns: v.string(),
  handler: async (ctx): Promise<string> => {
    if (!features.notificationsEnabled)
      throw new ConvexError("Notifications disabled.");
    const current = await ctx.runQuery(internal.notifications.webKeys, {});
    return (
      current?.publicKey ??
      ctx.runMutation(internal.notifications.ensureKeys, generateVAPIDKeys())
    );
  },
});

export const dispatch = internalAction({
  args: { id: v.id("notificationDeliveries"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const job = await ctx.runMutation(internal.notifications.prepare, args);
    if (!job) return null;
    let result: Result;
    if (job.code !== undefined) result = { status: "failed", code: job.code };
    else {
      const { fingerprint: _fingerprint, receiptToken, ...message } = job;
      const receiptUrl =
        message.endpoint.platform === "ios" &&
        env.CONVEX_SITE_URL?.startsWith("https://")
          ? new URL(notificationReceiptPath, env.CONVEX_SITE_URL).href
          : undefined;
      const sendReceiptToken =
        message.endpoint.platform === "web" || receiptUrl !== undefined
          ? receiptToken
          : undefined;
      try {
        result = await deliver(
          {
            ...message,
            attempt: args.attempt,
            deliveryId: args.id,
            receiptToken: sendReceiptToken,
            receiptUrl,
          },
          env,
          {
            bundleId: features.iosBundleId,
            packageName: features.androidApplicationId,
            origin: env.CONVEX_SITE_URL,
            webKeys: () => ctx.runQuery(internal.notifications.webKeys, {}),
            sign: (body) =>
              ctx.runMutation(internal.notifications.sign, {
                reportId: args.id,
                body,
              }),
          },
        );
      } catch {
        result = { status: "retry", code: "transport_error" };
      }
    }
    await ctx.runMutation(internal.notifications.finish, {
      ...args,
      result,
      ...("fingerprint" in job && { fingerprint: job.fingerprint }),
    });
    return null;
  },
});
