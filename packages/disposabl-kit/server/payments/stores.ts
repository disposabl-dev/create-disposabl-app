import { ConvexError } from "convex/values";
import { decodeJwt } from "jose";
import {
  googleBasePlanId,
  isSubscription,
  type PaymentsCatalog,
  type Receipt,
} from "../../payments";
import { decodeBase64Utf8, sha256Hex } from "../lib/encoding";
import { googleOAuthToken, signPkcs8Jwt } from "../lib/jwt";
import type { VerifiedPurchase } from "./autumn";
import { storeReady, type PaymentEnv } from "./config";

export type StoreConfig = {
  catalog: PaymentsCatalog;
  iosBundleId?: string;
  androidApplicationId?: string;
  googleBasePlanId?: string;
};
export type PlayOrder = {
  testPurchase?: object;
  testPurchaseContext?: object;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  obfuscatedExternalAccountId?: string;
  subscriptionState?: string;
  acknowledgementState?: string;
  purchaseStateContext?: { purchaseState: string };
  lineItems?: {
    productId: string;
    expiryTime: string;
    latestSuccessfulOrderId: string;
    offerDetails?: { basePlanId: string };
  }[];
  productLineItem?: {
    productId: string;
    productOfferDetails?: { quantity: number; consumptionState: string };
  }[];
};

function valid(condition: unknown): asserts condition {
  if (!condition) throw new ConvexError("Store purchase could not be verified.");
}

async function lookup<T>(url: string, token: string, allowNotFound = false): Promise<T | null> {
  const res = await fetch(url, {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
  });
  if (allowNotFound && res.status === 404) return null;
  valid(res.ok);
  return (await res.json()) as T;
}

export function applePurchase(
  data: Record<string, unknown>,
  transaction: string,
  sandbox: boolean,
  config: StoreConfig,
): VerifiedPurchase {
  const iosBundleId = config.iosBundleId?.trim(),
    product = config.catalog.storeProductFor(String(data.productId));
  valid(
    iosBundleId &&
      product &&
      data.transactionId === transaction &&
      data.bundleId === iosBundleId &&
      data.environment === (sandbox ? "Sandbox" : "Production"),
  );
  const subscription = isSubscription(product),
    appToken =
      typeof data.appAccountToken === "string" && data.appAccountToken.length > 0
        ? data.appAccountToken
        : null;
  valid(
    (data.quantity === 1 || (subscription && data.quantity == null)) &&
      appToken &&
      data.type === (subscription ? "Auto-Renewable Subscription" : "Consumable"),
  );
  const expires = subscription ? Number(data.expiresDate) : undefined;
  if (subscription) valid(Number.isSafeInteger(expires));
  return {
    store: "apple",
    account: appToken.toLowerCase(),
    sandbox,
    product,
    order: transaction,
    expires,
    revoked: data.revocationDate != null || data.isUpgraded === true,
  };
}

async function apple(env: PaymentEnv, transaction: string, sandbox: boolean, config: StoreConfig) {
  const iosBundleId = config.iosBundleId?.trim();
  valid(iosBundleId && /^\d{1,32}$/.test(transaction));
  const jwt = await signPkcs8Jwt({
    privateKey: env.APP_STORE_PRIVATE_KEY!,
    alg: "ES256",
    kid: env.APP_STORE_KEY_ID,
    typ: "JWT",
    iss: env.APP_STORE_ISSUER_ID!,
    aud: "appstoreconnect-v1",
    exp: "5m",
    claims: { bid: iosBundleId },
  });
  const targets: ReadonlyArray<readonly [string, boolean]> = sandbox
    ? [["api.storekit-sandbox.apple.com", true]]
    : [
        ["api.storekit.apple.com", false],
        ["api.storekit-sandbox.apple.com", true],
      ];
  for (let i = 0; i < targets.length; i++) {
    const [host, isSandbox] = targets[i],
      res = await lookup<{ signedTransactionInfo?: unknown }>(
        `https://${host}/inApps/v1/transactions/${transaction}`,
        jwt,
        i < targets.length - 1,
      );
    if (res) {
      valid(typeof res.signedTransactionInfo === "string");
      return {
        purchase: applePurchase(
          decodeJwt(res.signedTransactionInfo),
          transaction,
          isSandbox,
          config,
        ),
      };
    }
  }
  throw new ConvexError("Store purchase could not be verified.");
}

export function googlePurchase(
  data: PlayOrder,
  subscription: boolean,
  sandbox: boolean,
  tokenHash: string,
  config: StoreConfig,
): VerifiedPurchase {
  const isTest = !!(data.testPurchase || data.testPurchaseContext);
  if (sandbox) valid(isTest);
  if (subscription) {
    const item = data.lineItems?.[0],
      product = item ? config.catalog.storeProductFor(item.productId) : null;
    const expectedBasePlanId =
      product && isSubscription(product)
        ? googleBasePlanId(product, config.googleBasePlanId)
        : null;
    const acct = data.externalAccountIdentifiers?.obfuscatedExternalAccountId?.trim(),
      expires = item ? Date.parse(item.expiryTime) : NaN;
    valid(
      item &&
        data.lineItems?.length === 1 &&
        item.latestSuccessfulOrderId &&
        product &&
        isSubscription(product) &&
        item.offerDetails?.basePlanId === expectedBasePlanId &&
        acct &&
        Number.isSafeInteger(expires),
    );
    return {
      store: "google",
      account: acct.toLowerCase(),
      sandbox: isTest,
      product,
      order: item.latestSuccessfulOrderId,
      expires,
      revoked: data.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED",
    };
  }
  const item = data.productLineItem?.[0],
    product = item ? config.catalog.storeProductFor(item.productId) : null;
  const acct = data.obfuscatedExternalAccountId?.trim(),
    state = data.purchaseStateContext?.purchaseState;
  valid(
    item &&
      data.productLineItem?.length === 1 &&
      product &&
      !isSubscription(product) &&
      acct &&
      (item.productOfferDetails?.quantity ?? 1) === 1 &&
      (state === "PURCHASED" || state === "CANCELLED"),
  );
  return {
    store: "google",
    account: acct.toLowerCase(),
    sandbox: isTest,
    product,
    order: tokenHash,
    revoked: state === "CANCELLED",
  };
}

async function google(
  env: PaymentEnv,
  token: string,
  subscription: boolean,
  sandbox: boolean,
  config: StoreConfig,
) {
  const androidApplicationId = config.androidApplicationId?.trim();
  valid(androidApplicationId && /^[A-Za-z0-9._-]{16,512}$/.test(token));
  const { client_email, private_key } = JSON.parse(env.GOOGLE_PLAY_SERVICE_ACCOUNT!) as {
    client_email?: unknown;
    private_key?: unknown;
  };
  valid(typeof client_email === "string" && typeof private_key === "string");
  let access: string;
  try {
    access = await googleOAuthToken(
      { client_email, private_key },
      "https://www.googleapis.com/auth/androidpublisher",
    );
  } catch {
    throw new ConvexError("Store purchase could not be verified.");
  }
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(androidApplicationId)}/purchases`;
  const data = await lookup<PlayOrder>(
    `${base}/${subscription ? "subscriptionsv2" : "productsv2"}/tokens/${encodeURIComponent(token)}`,
    access,
  );
  valid(data);
  const purchase = googlePurchase(data, subscription, sandbox, await sha256Hex(token), config);
  const playPost = async (path: string, body?: string) => {
    const res = await fetch(`${base}/${path}`, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + access,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body } : {}),
    });
    valid(res.ok);
  };
  return {
    purchase,
    finish: async () => {
      if (purchase.revoked) return;
      const prodPath = `${encodeURIComponent(purchase.product.id)}/tokens/${encodeURIComponent(token)}`;
      if (subscription) {
        if (data.acknowledgementState !== "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED")
          await playPost(`subscriptions/${prodPath}:acknowledge`, "{}");
      } else if (
        data.productLineItem?.[0]?.productOfferDetails?.consumptionState !==
        "CONSUMPTION_STATE_CONSUMED"
      )
        await playPost(`products/${prodPath}:consume`);
    },
  };
}

export async function verify(
  env: PaymentEnv,
  receipt: Receipt,
  sandbox: boolean,
  config: StoreConfig,
): Promise<{ purchase: VerifiedPurchase; finish?: () => Promise<void> }> {
  if (!storeReady(env, receipt.store)) throw new ConvexError("Store purchases are unavailable.");
  return receipt.store === "apple"
    ? apple(env, receipt.token, sandbox, config)
    : google(env, receipt.token, receipt.subscription, sandbox, config);
}

export function notification(body: Record<string, unknown>, config: StoreConfig): Receipt | null {
  try {
    if (typeof body.signedPayload === "string") {
      const iosBundleId = config.iosBundleId?.trim(),
        payload = iosBundleId
          ? (decodeJwt(body.signedPayload) as { data?: { signedTransactionInfo?: unknown } })
          : null;
      const tx =
        typeof payload?.data?.signedTransactionInfo === "string"
          ? decodeJwt(payload.data.signedTransactionInfo)
          : null;
      const product =
        tx && typeof tx.transactionId === "string" && tx.bundleId === iosBundleId
          ? config.catalog.storeProductFor(String(tx.productId))
          : null;
      return product
        ? {
            store: "apple",
            token: String(tx!.transactionId),
            subscription: isSubscription(product),
          }
        : null;
    }
    const androidApplicationId = config.androidApplicationId?.trim(),
      raw = (body.message as { data?: unknown } | undefined)?.data;
    if (!androidApplicationId || typeof raw !== "string") return null;
    const msg = JSON.parse(decodeBase64Utf8(raw)) as {
      packageName?: string;
      subscriptionNotification?: { purchaseToken?: string };
      oneTimeProductNotification?: { purchaseToken?: string };
      voidedPurchaseNotification?: { purchaseToken?: string; productType?: number };
    };
    if (msg.packageName !== androidApplicationId) return null;
    if (msg.subscriptionNotification?.purchaseToken)
      return {
        store: "google",
        token: msg.subscriptionNotification.purchaseToken,
        subscription: true,
      };
    if (msg.oneTimeProductNotification?.purchaseToken)
      return {
        store: "google",
        token: msg.oneTimeProductNotification.purchaseToken,
        subscription: false,
      };
    if (msg.voidedPurchaseNotification?.purchaseToken)
      return {
        store: "google",
        token: msg.voidedPurchaseNotification.purchaseToken,
        subscription: msg.voidedPurchaseNotification.productType === 1,
      };
  } catch {
    return null;
  }
  return null;
}
