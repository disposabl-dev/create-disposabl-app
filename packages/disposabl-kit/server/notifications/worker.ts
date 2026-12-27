import { actionGeneric, internalActionGeneric, makeFunctionReference } from "convex/server";
import { ConvexError, v, type GenericId, type Infer } from "convex/values";
import type { DisposablFeatures } from "../../features";
import {
  notificationReceiptPath,
  type Content,
  type Endpoint,
  type pushEnv,
  type Result,
} from "./schema";
import { deliver, generateVAPIDKeys } from "./transport";

type WebKeys = { publicKey: string; privateKey: string };
type PrepareResult =
  | null
  | { code: string }
  | {
      endpoint: Endpoint;
      fingerprint: string;
      content: Content;
      notificationId: GenericId<"notifications">;
      expiresAt: number;
      receiptToken: string;
    };
export type PushWorkerOptions = {
  env: { [K in keyof typeof pushEnv]?: Infer<(typeof pushEnv)[K]> } & { CONVEX_SITE_URL?: string };
  features: Pick<
    DisposablFeatures,
    "notificationsEnabled" | "iosBundleId" | "androidApplicationId"
  >;
};

const webKeysRef = makeFunctionReference<"query", Record<string, never>, WebKeys | null>(
  "notifications:webKeys",
);
const ensureKeysRef = makeFunctionReference<"mutation", WebKeys, string>(
  "notifications:ensureKeys",
);
const prepareRef = makeFunctionReference<
  "mutation",
  { id: GenericId<"notificationDeliveries">; attempt: number },
  PrepareResult
>("notifications:prepare");
const signRef = makeFunctionReference<"mutation", { reportId: string; body: string }, string>(
  "notifications:sign",
);
const finishRef = makeFunctionReference<
  "mutation",
  {
    id: GenericId<"notificationDeliveries">;
    attempt: number;
    result: Result;
    fingerprint?: string;
  },
  null
>("notifications:finish");

export function pushWorkerApi({ env, features }: PushWorkerOptions) {
  return {
    webKey: actionGeneric({
      args: {},
      returns: v.string(),
      handler: async (ctx): Promise<string> => {
        if (!features.notificationsEnabled) throw new ConvexError("Notifications disabled.");
        return (
          (await ctx.runQuery(webKeysRef, {}))?.publicKey ??
          ctx.runMutation(ensureKeysRef, generateVAPIDKeys())
        );
      },
    }),
    dispatch: internalActionGeneric({
      args: { id: v.id("notificationDeliveries"), attempt: v.number() },
      returns: v.null(),
      handler: async (ctx, args): Promise<null> => {
        const job = await ctx.runMutation(prepareRef, args);
        if (!job) return null;
        let result: Result;
        if ("code" in job) result = { status: "failed", code: job.code };
        else {
          const { fingerprint: _fp, receiptToken, ...message } = job;
          const receiptUrl =
            message.endpoint.platform === "ios" && env.CONVEX_SITE_URL?.startsWith("https://")
              ? new URL(notificationReceiptPath, env.CONVEX_SITE_URL).href
              : undefined;
          try {
            result = await deliver(
              {
                ...message,
                attempt: args.attempt,
                deliveryId: args.id,
                receiptUrl,
                receiptToken:
                  message.endpoint.platform === "web" || receiptUrl ? receiptToken : undefined,
              },
              env,
              {
                bundleId: features.iosBundleId,
                packageName: features.androidApplicationId,
                origin: env.CONVEX_SITE_URL ?? "",
                webKeys: () => ctx.runQuery(webKeysRef, {}),
                sign: (body) => ctx.runMutation(signRef, { reportId: args.id, body }),
              },
            );
          } catch {
            result = { status: "retry", code: "transport_error" };
          }
        }
        await ctx.runMutation(finishRef, {
          ...args,
          result,
          ...("fingerprint" in job ? { fingerprint: job.fingerprint } : {}),
        });
        return null;
      },
    }),
  };
}
