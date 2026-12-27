import { feedbackRelay, feedbackRelayPath } from "@disposabl/kit/server/feedback";
import { notificationReceiptPath } from "@disposabl/kit/server/notifications/schema";
import { storeWebhook } from "@disposabl/kit/server/payments/api";
import { catalog } from "../../../payments";
import { env } from "./_generated/server";
import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import platforms from "../platforms.generated.json";
import { components } from "./_generated/api";
import { features } from "./features";
import { receipt as notificationReceipt } from "./notifications";
import { registerRoutes } from "./platformKeys";

const http = createHttpRouter(components.staticHosting, registerRoutes, [], {
  features,
  cliConfig: platforms.cli,
});

http.route({ path: feedbackRelayPath, method: "POST", handler: feedbackRelay(env) });

if (features.paymentsEnabled) {
  http.route({ path: "/payments/store", method: "POST", handler: storeWebhook({ env, features, catalog }) });
}

http.route({ path: notificationReceiptPath, method: "POST", handler: notificationReceipt });

export default http;
