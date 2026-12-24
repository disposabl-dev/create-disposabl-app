import { paymentsApi } from "@disposabl/kit/server/payments/api";
import { catalog } from "../../../payments";
import { env } from "./_generated/server";
import { features } from "./features";

export { owner, storeAccount } from "@disposabl/kit/server/payments/accounts";
export const { current, open, prepare, sync, reconcile } = paymentsApi({ env, features, catalog });
