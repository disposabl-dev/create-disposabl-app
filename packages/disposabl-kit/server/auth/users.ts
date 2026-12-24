import {
  internalMutationGeneric,
  mutationGeneric,
  type FunctionReference,
  type GenericDataModel,
  type GenericMutationCtx,
} from "convex/server";
import { ConvexError, type GenericId, type Infer, v } from "convex/values";
import { requireUserId } from "../lib/auth";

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
  authPassword?: {
    public: {
      deleteUser: FunctionReference<"mutation", "internal", { userId: string }, null>;
    };
  };
  authEmail?: {
    verifiedEmails: {
      deleteUser: FunctionReference<"mutation", "internal", { userId: string }, unknown>;
    };
  };
  authGoogle?: {
    provider: {
      deleteUser: FunctionReference<"mutation", "internal", { userId: string }, unknown>;
    };
  };
  authApple?: {
    provider: {
      deleteUser: FunctionReference<"mutation", "internal", { userId: string }, unknown>;
    };
  };
  authUsername?: {
    public: {
      deleteUsername: FunctionReference<"mutation", "internal", { userId: string }, unknown>;
    };
  };
  files?: {
    lib: {
      deleteUserFiles: FunctionReference<"mutation", "internal", { userId: string }, unknown>;
    };
  };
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
  agent?: {
    users: {
      deleteAllForUserIdAsync: FunctionReference<
        "mutation",
        "internal",
        { userId: string },
        unknown
      >;
    };
  };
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

export type PurgeUserAccountOptions<Ctx extends AccountDeletionCtx = GenericMutationCtx<GenericDataModel>> = {
  /** Delete any approved `desktopRequests` approval links for this user. Defaults to `true`. */
  clearDesktopRequests?: boolean;
  /** Optional hook to delete app-specific tables belonging to the user in the same transaction. */
  onDelete?: (ctx: Ctx, userId: GenericId<"users">) => Promise<void>;
};

export type AccountDeletionApiOptions<Ctx extends AccountDeletionCtx = GenericMutationCtx<GenericDataModel>> =
  PurgeUserAccountOptions<Ctx> & {
    enabled?: boolean;
  };

function assertPlainComponentsObject(components: AccountDeletionComponents) {
  if (!Object.hasOwn(components, "auth")) {
    throw new Error(
      "accountDeletionApi/purgeUserAccount requires a plain object of installed components (e.g. { auth: components.auth, ... }), not the raw Convex `components` proxy.",
    );
  }
}

function hasComponent<K extends keyof AccountDeletionComponents>(
  components: AccountDeletionComponents,
  key: K,
): components is AccountDeletionComponents & Required<Pick<AccountDeletionComponents, K>> {
  return Object.hasOwn(components, key) && Boolean(components[key]);
}

/**
 * Permanently erases a user's Convex Auth v2 sessions, identity records across all installed
 * auth components, uploaded files, MCP grants, agent threads, approved desktop approval links,
 * app-specific data (via `onDelete`), and the `users` document.
 *
 * Apps must separately handle data held by external providers.
 * Idempotent: safe to call again if a user or their sessions were already removed.
 */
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

  const deletions: Array<Promise<unknown>> = [];
  // The starter's auth patch adds this to the password component in v2.1.0.
  if (hasComponent(components, "authPassword")) {
    deletions.push(ctx.runMutation(components.authPassword.public.deleteUser, { userId }));
  }
  if (hasComponent(components, "authEmail")) {
    deletions.push(ctx.runMutation(components.authEmail.verifiedEmails.deleteUser, { userId }));
  }
  if (hasComponent(components, "authGoogle")) {
    deletions.push(ctx.runMutation(components.authGoogle.provider.deleteUser, { userId }));
  }
  if (hasComponent(components, "authApple")) {
    deletions.push(ctx.runMutation(components.authApple.provider.deleteUser, { userId }));
  }
  if (hasComponent(components, "authUsername")) {
    deletions.push(ctx.runMutation(components.authUsername.public.deleteUsername, { userId }));
  }
  if (hasComponent(components, "files")) {
    deletions.push(ctx.runMutation(components.files.lib.deleteUserFiles, { userId }));
  }
  if (hasComponent(components, "agent")) {
    deletions.push(ctx.runMutation(components.agent.users.deleteAllForUserIdAsync, { userId }));
  }
  await Promise.all(deletions);

  let revokedGrants = 0;
  if (hasComponent(components, "mcp")) {
    const mcp = components.mcp;
    const grants = await ctx.runQuery(mcp.grants.list, { userId });
    if (grants.length) {
      const revoked = await Promise.all(
        grants.map((grant) =>
          ctx.runMutation(mcp.grants.revoke, { userId, grantId: grant._id }),
        ),
      );
      revokedGrants = revoked.filter(Boolean).length;
    }
  }

  if (options.clearDesktopRequests !== false) {
    const userRequests = await ctx.db
      .query("desktopRequests")
      .withIndex("by_user", (q) => q.eq("state.userId", userId))
      .collect();
    if (userRequests.length) {
      await Promise.all(
        userRequests.map((req) =>
          ctx.db.delete("desktopRequests", req._id as GenericId<"desktopRequests">),
        ),
      );
    }
  }

  if (options.onDelete) {
    await options.onDelete(ctx, userId);
  }

  if (await ctx.db.get("users", userId)) {
    await ctx.db.delete("users", userId);
  }

  return { deleted: true as const, revokedSessions, revokedGrants };
}

/**
 * Builds `purgeAccount` (internalMutation) and `deleteAccount` (public authenticated mutation)
 * backed by `purgeUserAccount`.
 */
export function accountDeletionApi<
  Ctx extends AccountDeletionCtx = GenericMutationCtx<GenericDataModel>,
>(
  components: AccountDeletionComponents,
  options: AccountDeletionApiOptions<Ctx> = {},
) {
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
        const userId = await requireUserId(ctx);
        await purgeUserAccount(ctx as unknown as Ctx, components, userId, options);
        return null;
      },
    }),
  };
}
