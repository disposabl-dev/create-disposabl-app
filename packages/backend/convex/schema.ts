import { feedbackTables } from "@disposabl/kit/server/feedback";
import { defineSchema } from "convex/server";
import { paymentTables } from "@disposabl/kit/server/payments/accounts";
import { authTables } from "@disposabl/kit/server/auth/schema";

export default defineSchema({ ...authTables, ...paymentTables, ...feedbackTables });
