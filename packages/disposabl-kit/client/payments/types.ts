import type { FunctionReference } from "convex/server";
import type { ReactNode } from "react";
import type { Product, Receipt, Store } from "../../payments";

export type PaymentStatus = {
  credits: number;
  plan: string | null;
  source: Store | "web" | null;
  sandbox: boolean;
  apple: boolean;
  google: boolean;
};
export type Offer = { price: string };
export type StoreEvents = {
  deliver: (receipt: Receipt) => Promise<void>;
  restoreRequired: () => void;
  pending: () => void;
  cancel: () => void;
  fail: (error?: unknown) => void;
};

export type NativeStore = {
  id: Store;
  Host?: () => ReactNode;
  listen: (events: StoreEvents) => () => void;
  load: () => Promise<Record<string, Offer>>;
  buy: (product: Product, offer: Offer, account: string, events: StoreEvents) => Promise<void>;
  restore: (events: StoreEvents) => Promise<void>;
  manage: () => Promise<void>;
};

export type PlayReceipt = { productId: string; token: string; pending: boolean };
export type PlayBillingBridge = {
  onUpdate: (listener: (status: string, items: PlayReceipt[]) => void) => () => void;
  restore: () => Promise<PlayReceipt[]>;
  prices: (
    subscriptions: string[],
    basePlanIds: string[],
    topups: string[],
  ) => Promise<Record<string, string>>;
  buy: (
    productId: string,
    subscription: boolean,
    basePlanId: string,
    price: string,
    account: string,
  ) => Promise<void>;
  disconnect: () => Promise<void>;
};

export type PaymentsApi = {
  current: FunctionReference<"action", "public", Record<string, never>, PaymentStatus>;
  open: FunctionReference<"action", "public", { productId?: string }, { url: string }>;
  prepare: FunctionReference<"action", "public", { productId: string; store: Store }, string>;
  sync: FunctionReference<"action", "public", { receipt: Receipt }, null>;
};
