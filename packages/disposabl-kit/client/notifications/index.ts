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
  await One.SecureStore.setItem(key, id, {
    keychainAccessible: "whenUnlockedThisDeviceOnly",
  });
  return id;
}

export function nativeNotifications(
  client: PushClient,
  environment: "sandbox" | "production",
) {
  const api = One.Notifications;
  const save = (
    refreshOnly: boolean,
    token: { type: string; data: string },
  ) => {
    if (token.type === "ios")
      return client.save(
        { platform: "ios", environment, token: token.data },
        refreshOnly,
      );
    if (token.type === "android")
      return client.save(
        { platform: "android", token: token.data },
        refreshOnly,
      );
    throw new Error("Unsupported push provider");
  };
  return {
    async enable(prompt: boolean) {
      if (!api?.isPushAvailable())
        throw new Error("Install a build with push enabled.");
      if (One.platform === "android")
        await api.setChannel("default", {
          name: "Notifications",
          importance: "high",
        });
      const permission = prompt
        ? await api.requestPermissions()
        : await api.getPermissions();
      if (!permission.granted) {
        await client.remove();
        throw new Error("Allow notifications in device settings.");
      }
      await save(!prompt, await api.getDevicePushToken());
    },
    disable: client.remove,
    listen(
      open: (
        id: unknown,
        path: string | undefined,
        action: string,
        deliveryId?: unknown,
      ) => void,
      onError: (error: unknown) => void,
      onReceive?: (id: unknown, deliveryId?: unknown) => void,
    ) {
      if (!api?.isPushAvailable()) return () => {};
      const handle = (
        response: NonNullable<ReturnType<typeof api.getLastResponse>>,
      ) => {
        const data = response.notification.request.content.data;
        open(
          data?.notificationId,
          route(data?.url),
          response.actionIdentifier,
          data?.deliveryId,
        );
        api.clearLastResponse();
      };
      const response = api.addResponseReceivedListener(handle);
      const launch = api.getLastResponse();
      if (launch) handle(launch);
      const received = onReceive
        ? api.addReceivedListener((notification) => {
            const data = notification.request.content.data;
            onReceive(data?.notificationId, data?.deliveryId);
          })
        : undefined;
      const token = api.addPushTokenListener(
        (value) => void save(true, value).catch(onError),
      );
      return () => {
        response.remove();
        received?.remove();
        token.remove();
      };
    },
  };
}
