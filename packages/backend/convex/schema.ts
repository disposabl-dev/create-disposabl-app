import { authTables } from "@disposabl/kit/server/auth/schema";
import { feedbackTables } from "@disposabl/kit/server/feedback";
import { defineSchema } from "convex/server";

export default defineSchema({ ...authTables, ...feedbackTables });
