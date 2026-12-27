import { authTables } from "@disposabl/kit/server/auth/schema";
import { feedbackTables } from "@disposabl/kit/server/feedback";
import { notificationTables } from "@disposabl/kit/server/notifications/schema";
import { defineSchema } from "convex/server";

export default defineSchema({ ...authTables, ...feedbackTables, ...notificationTables });
