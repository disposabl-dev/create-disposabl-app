import { One } from "one";
import type { PaymentsCatalog } from "../../payments";
import { createAppleStore } from "./apple";
import type { NativeStore } from "./types";

export function createStore(catalog: PaymentsCatalog): NativeStore | undefined {
  return One.platform === "ios" ? createAppleStore(catalog) : undefined;
}
