# Notifications

Enable `notifications` in the features array of the root manifest, or scaffold with `bun create disposabl-app my-app --features authentication,notifications`. Choose web, iOS and/or Android. Authentication is optional. Use a new native runtime version when upgrading an existing app. Install a new binary before testing push. Older binaries cannot gain signing entitlements over the air.

## Setup

- Web uses HTTPS and a service worker at `/notifications.web.js`. The first subscription creates a stable VAPID pair on the app's own backend. Keep the private key private. Supported push endpoints include Chrome, Edge, Firefox and Apple. On iOS use a Home Screen web app.
- Managed native delivery signs the exact payload with a short-lived Convex deployment JWT and posts to `https://www.disposabl.dev/api/notifications`. Enable notifications in Disposabl for this app or use `disposabl notifications enable --app <appId>`. Authorize Google Cloud and connect Apple Push and App Store Connect as prompted. The registered Convex deployment must match the app. Arbitrary previews cannot send production pushes.
- For Android, give CI the matching raw Firebase config via GOOGLE_SERVICES_JSON. For local builds point DISPOSABL_GOOGLE_SERVICES_FILE to its absolute path. Use the installed app's exact package ID. Create custom channels with One.Notifications.setChannel before sending.
- For iOS development the default is sandbox. Set DISPOSABL_APNS_ENV to production for distribution builds and their OTA bundles. TestFlight uses production APNs. CI signs the image service extension with a separate bundle ID ending in .NotificationService. The team must allow provisioning. Explicit signing profiles must contain the production entitlement.
- For self-hosting, set PUSH_FCM_SERVICE_ACCOUNT (service account JSON with send permission) and/or PUSH_APNS_TEAM_ID, PUSH_APNS_KEY_ID, PUSH_APNS_PRIVATE_KEY (PEM) and PUSH_APNS_ENVIRONMENT (sandbox or production) only in Convex. Direct credentials override the relay separately by platform. Keep sandbox and production deployments separate in direct mode.

## Send

Call the internal mutation after authorizing the event. The recipient comes from trusted backend state. Never expose arbitrary message sending as an unauthenticated mutation.

```ts
await ctx.runMutation(internal.notifications.send, {
  to: { userId },
  dedupeKey: "order-ready-" + orderId,
  sendAt: Date.now() + 60_000,
  ttlSeconds: 3600,
  platforms: ["ios", "android", "web"],
  content: {
    title: "Order ready", body: "Your order is ready for pickup.",
    subtitle: "Pickup", category: "orders", group: "pickup",
    url: "/orders/" + orderId, image: "https://example.org/pickup.jpg",
    badge: 1, sound: "default", priority: "high", collapseId: "pickup",
    data: { orderId },
    ios: { interruption: "active", relevance: 0.8 },
    android: { channel: "default", color: "<brand-primary-hex>", sticky: false },
    web: { requireInteraction: true, actions: [{ title: "View orders", url: "/orders" }] },
  },
})
```

Use `to: { deviceId }` for a registered installation, including a guest. Resolve device ownership on the server. For a list, use `internal.notifications.sendMany` with `users` instead of `to`, at most 20 user IDs per batch. For recurring events, schedule one send per occurrence with a stable occurrence key. The first message for an owner and dedupe key wins. Devices are selected when queued, up to 32 per recipient. Rotate registrations by keeping the same installation secret. A signed-out session cannot receive subsequent sends.

Only title and body are required inside content. Keep payloads short (3500 UTF-8 bytes before provider formatting), metadata string-valued, media public HTTPS, and routes app-relative. Never send secrets or sensitive lock-screen text. Use a small JPEG or PNG below 1 MB for broad compatibility. Media, sound, badge, action buttons, channel settings and interruption behavior depend on OS support and user settings. Use category identifiers registered on iOS for custom actions. Web accepts up to two buttons, an icon and a badge URL. Android icon names must reference bundled drawables. Text remains available if iOS cannot attach the media.

## Reliability, delivery status, and insights

The generated control requests permission on a user gesture. Keep installation secrets private. The client can call notifications.preference with a category and enabled flag, notifications.inbox for the latest 50 items, notifications.confirmDelivery for foreground arrival confirmation, and notifications.markRead. These calls require the installation secret. The inbox is independent of system notification permission. Disable removes the registration. Use internal.notifications.cancel with notificationId before dispatch to cancel a scheduled alert. Already dispatched messages cannot be recalled.

Query internal.notifications.status with a notificationId for the full delivery rollup (`cancelled`, `scheduled`, `sending`, `accepted`, `delivered`, `partially_failed`, `failed`, or `no_devices`), top-level first-seen timestamps (`firstAcceptedAt`, `firstDeliveredAt`, `firstOpenedAt`, `readAt`), counts, and per-device delivery records (`platform`, `state`, `attempt`, `code`, `acceptedAt`, `providerId`, `deliveredAt`, `deliveredVia`, `openedAt`, `actionId`, `failedAt`). Query internal.notifications.insights with optional `since`, `until`, `category`, and `limit` (up to 100) for bounded aggregate counts, per-platform breakdowns, delivery receipt sources, failure codes, and average acceptance/delivery/open latencies.

A timer starts each attempt, transient failures respect Retry-After with exponential backoff, and a 90-second deadline recovers abandoned work. Six attempts maximum. TTL defaults to one day and caps at four weeks. Provider acceptance (`acceptedAt`) does not prove device display; device delivery (`deliveredAt`) is confirmed separately via scoped per-delivery receipts from the web service worker (`web_push`), the iOS notification service extension (`ios_extension`), native foreground arrival (`foreground`), or notification taps (`open`). On Android, background notification-tray alerts do not wake app code until tapped, so background deliveries confirm `acceptedAt` at FCM and `deliveredAt`/`openedAt` on foreground arrival or tap. A crash after external acceptance may cause a repeat; stable collapse IDs and tags help coalesce repeats.

Before release test an unpublished APK, TestFlight and HTTPS in a supported browser. Register a device, send to its ID, verify foreground/background and cold-start taps and images, then revoke permission and repeat. No store publication is required.
