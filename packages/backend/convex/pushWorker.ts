"use node";
import { pushWorkerApi } from "@disposabl/kit/server/notifications/worker";
import { env } from "./_generated/server";
import { features } from "./features";

export const { webKey, dispatch } = pushWorkerApi({ env, features });
