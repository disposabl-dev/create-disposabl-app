import { One } from "one";
import { isSubscription, type PaymentsCatalog } from "../../payments";
import type { NativeStore, StoreEvents } from "./types";

type Transaction = Awaited<ReturnType<typeof One.Purchases.getCurrentEntitlements>>[number];

export function createAppleStore(catalog: PaymentsCatalog): NativeStore {
  const inFlight = new Map<string, Promise<void>>();
  async function deliver(item: Transaction, events: StoreEvents, finish = true) {
    const product = catalog.storeProductFor(item.productId);
    if (!product) return;
    const pending = inFlight.get(item.id);
    if (pending) return pending;
    const verified = events.deliver({
      store: "apple",
      token: item.id,
      subscription: isSubscription(product),
    });
    const work = finish ? verified.then(() => One.Purchases.finishTransaction(item.id)) : verified;
    inFlight.set(item.id, work);
    try {
      await work;
    } finally {
      inFlight.delete(item.id);
    }
  }
  return {
    id: "apple",
    listen(events) {
      let active = true;
      const onErr = (err: unknown) => {
        if (active) events.fail(err);
      };
      const remove = One.Purchases.addTransactionListener((u) => {
        if (active && u.status === "verified" && u.transaction)
          void deliver(u.transaction, events).catch(onErr);
      });
      void One.Purchases.getUnfinishedTransactions()
        .then(async (items) => {
          for (const item of items) {
            if (!active) return;
            await deliver(item, events).catch(onErr);
          }
        })
        .catch(onErr);
      return () => {
        active = false;
        remove();
      };
    },
    async load() {
      return Object.fromEntries(
        (await One.Purchases.getProducts(catalog.products.map((p) => p.id))).map((i) => [
          i.id,
          { price: i.displayPrice },
        ]),
      );
    },
    async buy(product, _offer, account, events) {
      const res = await One.Purchases.purchase(product.id, account);
      if (res.status === "cancelled") return events.cancel();
      if (res.status === "pending") return events.pending();
      if (!res.transaction) return events.fail();
      await deliver(res.transaction, events);
    },
    async restore(events) {
      const { status } = await One.Purchases.sync();
      if (status === "cancelled") {
        events.cancel();
        return;
      }
      const owned = await One.Purchases.getCurrentEntitlements(),
        unfinished = await One.Purchases.getUnfinishedTransactions(),
        pending = new Set(unfinished.map((i) => i.id));
      for (const item of owned)
        try {
          await deliver(item, events, pending.delete(item.id));
        } catch (e) {
          events.fail(e);
        }
      for (const item of unfinished)
        if (pending.has(item.id))
          try {
            await deliver(item, events, true);
          } catch (e) {
            events.fail(e);
          }
    },
    manage: () => One.Purchases.showManageSubscriptions(),
  };
}
