import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { getAuthUserId } from "@convex-dev/auth/server";
import { query } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { v } from "convex/values";

export const me = internalQuery({
  platforms: true,
  description: "Read your username.",
  args: { userId: v.id("users") },
  returns: v.object({ username: v.union(v.string(), v.null()) }),
  handler: async (ctx, { userId }) => ({
    username: await ctx.runQuery(components.authUsername.public.getUsername, { userId }),
  }),
});

export const viewer = query({
  args: {},
  returns: v.union(v.string(), v.null()),
  handler: async (ctx): Promise<string | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    return (await ctx.runQuery(internal.users.me, { userId })).username;
  },
});
