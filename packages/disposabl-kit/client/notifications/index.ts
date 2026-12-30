import { One } from "one";
import type { Endpoint } from "../../server/notifications/schema";

export type { Endpoint };
export type PushClient = {
  key: () => Promise<string>;
  save: (endpoint: Endpoint, refreshOnly: boolean) => Promise<void>;
  remove: () => Promise<void>;
};

export function route(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /%2f|%5c/i.test(value)
  )
    return;
  if (Array.from(value).every((c) => c.charCodeAt(0) >= 32)) return value;
}

const key = "disposabl.push.installation";
export async function nativeInstallation() {
  const saved = await One.SecureStore.getItem(key);
  if (saved) return saved;
  const id = crypto.randomUUID() + crypto.randomUUID();
  await One.SecureStore.setItem(key, id, { keychainAccessible: "whenUnlockedThisDeviceOnly" });
  return id;
}

export function nativeNotifications(client: PushClient, environment: "sandbox" | "production") {
  const api = One.Notifications;
  const save = (refreshOnly: boolean, token: { type: string; data: string }) => {
    if (token.type === "ios")
      return client.save({ platform: "ios", environment, token: token.data }, refreshOnly);
    if (token.type === "android")
      return client.save({ platform: "android", token: token.data }, refreshOnly);
    throw new Error("Unsupported push provider");
  };
  return {
    async enable(prompt: boolean) {
      if (!api?.isPushAvailable()) throw new Error("Install a build with push enabled.");
      if (One.platform === "android")
        await api.setChannel("default", { name: "Notifications", importance: "high" });
      try {
        if (!(prompt ? await api.requestPermissions() : await api.getPermissions()).granted) {
          await client.remove();
          throw new Error("Allow notifications in device settings.");
        }
        await save(!prompt, await api.getDevicePushToken());
      } catch (error) {
        const PermissionError = api.PermissionError;
        if (typeof PermissionError === "function" && error instanceof PermissionError) {
          await client.remove();
          throw new Error("Allow notifications in device settings.", { cause: error });
        }
        throw error;
      }
    },
    disable: client.remove,
    listen(
      open: (id: unknown, path: string | undefined, action: string, deliveryId?: unknown) => void,
      onError: (error: unknown) => void,
      onReceive?: (id: unknown, deliveryId?: unknown) => void,
    ) {
      if (!api?.isPushAvailable()) return () => {};
      const handle = (r: NonNullable<ReturnType<typeof api.getLastResponse>>) => {
        const d = r.notification.request.content.data;
        open(d?.notificationId, route(d?.url), r.actionIdentifier, d?.deliveryId);
        api.clearLastResponse();
      };
      const response = api.addResponseReceivedListener(handle),
        launch = api.getLastResponse();
      if (launch) handle(launch);
      const received = onReceive
        ? api.addReceivedListener((n) => {
            const d = n.request.content.data;
            onReceive(d?.notificationId, d?.deliveryId);
          })
        : undefined;
      const token = api.addPushTokenListener((v) => void save(true, v).catch(onError));
      return () => {
        response.remove();
        received?.remove();
        token.remove();
      };
    },
  };
}
