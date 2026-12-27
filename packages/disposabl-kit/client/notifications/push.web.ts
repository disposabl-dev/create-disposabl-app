import type { PushClient } from "./index";
import type { PushTransport } from "./push";

const STORAGE_KEY = "disposabl.push.installation",
  SW_PATH = "/notifications.web.js",
  SW_SCOPE = "/_notifications/";
const seenOpens = new Set<string>();
const postToActive = (message: unknown, canPost?: () => boolean) =>
  navigator.serviceWorker?.getRegistration(SW_SCOPE).then((reg) => {
    if ((!canPost || canPost()) && reg?.scope === location.origin + SW_SCOPE)
      reg.active?.postMessage(message);
  });

export async function installation() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) return saved;
  const value = crypto.randomUUID() + crypto.randomUUID();
  localStorage.setItem(STORAGE_KEY, value);
  return value;
}

function rememberOpen(nonce: string) {
  if (seenOpens.has(nonce)) return false;
  if (seenOpens.size >= 100) {
    const oldest = seenOpens.values().next().value;
    if (oldest !== undefined) seenOpens.delete(oldest);
  }
  seenOpens.add(nonce);
  return true;
}

export const transport: (
  client: PushClient,
  environment?: "sandbox" | "production",
) => PushTransport = (client) => ({
  async enable(prompt) {
    if (
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      !("Notification" in window)
    )
      throw new Error("Web Push is unavailable in this browser.");
    if ((prompt ? await Notification.requestPermission() : Notification.permission) !== "granted") {
      await client.remove();
      throw new Error("Allow notifications in browser settings.");
    }
    const worker = await navigator.serviceWorker.register(SW_PATH, { scope: SW_SCOPE }),
      sw = worker.installing ?? worker.waiting ?? worker.active;
    if (sw && sw.state !== "activated") {
      await new Promise<void>((resolve, reject) => {
        const check = () => {
          if (sw.state === "activated") {
            sw.removeEventListener("statechange", check);
            resolve();
          } else if (sw.state === "redundant") {
            sw.removeEventListener("statechange", check);
            reject(new Error("Could not activate Web Push."));
          }
        };
        sw.addEventListener("statechange", check);
        check();
      });
    }
    const sub =
      (await worker.pushManager.getSubscription()) ??
      (await worker.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: await client.key(),
      }));
    const { keys } = sub.toJSON();
    if (!keys?.auth || !keys.p256dh) throw new Error("Missing subscription keys.");
    await client.save(
      { platform: "web", endpoint: sub.endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } },
      !prompt,
    );
  },
  async disable() {
    await client.remove();
    const worker = await navigator.serviceWorker.getRegistration(SW_SCOPE);
    if (worker?.scope === location.origin + SW_SCOPE)
      await (await worker.pushManager.getSubscription())?.unsubscribe();
  },
  listen(open, onError) {
    let disposed = false;
    const handler = (event: MessageEvent) => {
      if (disposed || event.data?.type !== "push-open") return;
      const nonce =
        typeof event.data.nonce === "string" && event.data.nonce ? event.data.nonce : "";
      if (nonce) {
        const ack = { type: "push-open-ack", nonce };
        if (typeof ServiceWorker !== "undefined" && event.source instanceof ServiceWorker)
          event.source.postMessage(ack);
        else void postToActive(ack)?.catch(() => {});
        if (!rememberOpen(nonce)) return;
      }
      open(event.data.id, undefined, event.data.action, event.data.deliveryId);
    };
    navigator.serviceWorker?.addEventListener("message", handler);
    void postToActive({ type: "push-ready" }, () => !disposed)?.catch((error) => {
      if (!disposed) onError(error);
    });
    return () => {
      disposed = true;
      navigator.serviceWorker?.removeEventListener("message", handler);
    };
  },
});
