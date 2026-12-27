import {
  internalMutationGeneric,
  mutationGeneric,
  type FunctionReference,
  type GenericDataModel,
  type GenericMutationCtx,
} from "convex/server";
import { ConvexError, type GenericId, type Infer, v } from "convex/values";
import { requireUserId } from "../lib/auth";

type UserMutation<R = unknown> = FunctionReference<"mutation", "internal", { userId: string }, R>;

export type AccountDeletionComponents = {
  auth: {
    public: {
      listSessions: FunctionReference<
        "query",
        "internal",
        { userId: string },
        Array<{ sessionId: string }>
      >;
      revokeSessions: FunctionReference<
        "mutation",
        "internal",
        { sessionIds: Array<string> },
        Array<string>
      >;
    };
  };
  authPassword?: { public: { deleteUser: UserMutation<null> } };
  authEmail?: { verifiedEmails: { deleteUser: UserMutation } };
  authGoogle?: { provider: { deleteUser: UserMutation } };
  authApple?: { provider: { deleteUser: UserMutation } };
  authUsername?: { public: { deleteUsername: UserMutation } };
  files?: { lib: { deleteUserFiles: UserMutation } };
  mcp?: {
    grants: {
      list: FunctionReference<"query", "internal", { userId: string }, Array<{ _id: string }>>;
      revoke: FunctionReference<
        "mutation",
        "internal",
        { grantId: string; userId: string },
        boolean
      >;
    };
  };
  agent?: { users: { deleteAllForUserIdAsync: UserMutation } };
};

export const purgeAccountResult = v.object({
  deleted: v.literal(true),
  revokedSessions: v.number(),
  revokedGrants: v.number(),
});
export type PurgeAccountResult = Infer<typeof purgeAccountResult>;
type AccountDeletionCtx = Pick<
  GenericMutationCtx<GenericDataModel>,
  "db" | "runQuery" | "runMutation"
>;
export type PurgeUserAccountOptions<
  Ctx extends AccountDeletionCtx = GenericMutationCtx<GenericDataModel>,
> = {
  clearDesktopRequests?: boolean;
  onDelete?: (ctx: Ctx, userId: GenericId<"users">) => Promise<void>;
};
export type AccountDeletionApiOptions<
  Ctx extends AccountDeletionCtx = GenericMutationCtx<GenericDataModel>,
> = PurgeUserAccountOptions<Ctx> & { enabled?: boolean };

const assertPlainComponentsObject = (components: AccountDeletionComponents) => {
  if (!Object.hasOwn(components, "auth"))
    throw new Error(
      "accountDeletionApi/purgeUserAccount requires a plain object of installed components (e.g. { auth: components.auth, ... }), not the raw Convex `components` proxy.",
    );
};
const hasComponent = <K extends keyof AccountDeletionComponents>(
  c: AccountDeletionComponents,
  k: K,
): c is AccountDeletionComponents & Required<Pick<AccountDeletionComponents, K>> =>
  Object.hasOwn(c, k) && Boolean(c[k]);

const COMPONENT_DELETIONS: ReadonlyArray<
  readonly [
    keyof AccountDeletionComponents,
    (c: AccountDeletionComponents) => UserMutation | undefined,
  ]
> = [
  ["authPassword", (c) => c.authPassword?.public.deleteUser],
  ["authEmail", (c) => c.authEmail?.verifiedEmails.deleteUser],
  ["authGoogle", (c) => c.authGoogle?.provider.deleteUser],
  ["authApple", (c) => c.authApple?.provider.deleteUser],
  ["authUsername", (c) => c.authUsername?.public.deleteUsername],
  ["files", (c) => c.files?.lib.deleteUserFiles],
  ["agent", (c) => c.agent?.users.deleteAllForUserIdAsync],
];

export async function purgeUserAccount<Ctx extends AccountDeletionCtx>(
  ctx: Ctx,
  components: AccountDeletionComponents,
  userId: GenericId<"users">,
  options: PurgeUserAccountOptions<Ctx> = {},
): Promise<PurgeAccountResult> {
  assertPlainComponentsObject(components);
  const sessions = await ctx.runQuery(components.auth.public.listSessions, { userId });
  const revokedSessions = sessions.length
    ? (
        await ctx.runMutation(components.auth.public.revokeSessions, {
          sessionIds: sessions.map((s) => s.sessionId),
        })
      ).length
    : 0;
  await Promise.all(
    COMPONENT_DELETIONS.flatMap(([key, pick]) => {
      const ref = hasComponent(components, key) ? pick(components) : undefined;
      return ref ? [ctx.runMutation(ref, { userId })] : [];
    }),
  );
  let revokedGrants = 0;
  if (hasComponent(components, "mcp")) {
    const grants = await ctx.runQuery(components.mcp.grants.list, { userId });
    if (grants.length)
      revokedGrants = (
        await Promise.all(
          grants.map((g) =>
            ctx.runMutation(components.mcp.grants.revoke, { userId, grantId: g._id }),
          ),
        )
      ).filter(Boolean).length;
  }
  if (options.clearDesktopRequests !== false) {
    const reqs = await ctx.db
      .query("desktopRequests")
      .withIndex("by_user", (q) => q.eq("state.userId", userId))
      .collect();
    await Promise.all(
      reqs.map((r) => ctx.db.delete("desktopRequests", r._id as GenericId<"desktopRequests">)),
    );
  }
  if (options.onDelete) await options.onDelete(ctx, userId);
  if (await ctx.db.get("users", userId)) await ctx.db.delete("users", userId);
  return { deleted: true as const, revokedSessions, revokedGrants };
}

export function accountDeletionApi<
  Ctx extends AccountDeletionCtx = GenericMutationCtx<GenericDataModel>,
>(components: AccountDeletionComponents, options: AccountDeletionApiOptions<Ctx> = {}) {
  assertPlainComponentsObject(components);
  const enabled = options.enabled ?? true;
  return {
    purgeAccount: internalMutationGeneric({
      args: { userId: v.id("users") },
      returns: purgeAccountResult,
      handler: async (ctx, { userId }) =>
        purgeUserAccount(ctx as unknown as Ctx, components, userId, options),
    }),
    deleteAccount: mutationGeneric({
      args: {},
      returns: v.null(),
      handler: async (ctx) => {
        if (!enabled) throw new ConvexError("Account deletion is unavailable.");
        await purgeUserAccount(
          ctx as unknown as Ctx,
          components,
          await requireUserId(ctx),
          options,
        );
        return null;
      },
    }),
  };
}
