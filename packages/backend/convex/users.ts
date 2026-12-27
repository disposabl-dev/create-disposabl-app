import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { accountDeletionApi } from "@disposabl/kit/server/auth/users";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { authenticationEnabled } from "./features";
import { platform } from "./functions";

export const me = platform.internalQuery({
  platforms: true,
  description: "Read your user ID, account label and username if set.",
  args: { userId: v.id("users") },
  returns: v.object({ userId: v.id("users"), label: v.string(), username: v.union(v.string(), v.null()) }),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Account unavailable");
    const username = user.provider
      ? null
      : await ctx.runQuery(components.authUsername.public.getUsername, { userId });
    // Connected apps get a stable ID and a label without the account's email.
    return { userId, username, label: username ?? providerLabel(user.provider) };
  },
});

export const { purgeAccount, deleteAccount } = accountDeletionApi(
  {
    auth: components.auth,
    authPassword: components.authPassword,
    authUsername: components.authUsername,
    authGoogle: components.authGoogle,
    authApple: components.authApple,
    files: components.files,
    mcp: components.mcp,
  },
  { enabled: authenticationEnabled, onDelete: async (ctx, userId) => { await ctx.runMutation(internal.notifications.purge, { userId }); } },
);
