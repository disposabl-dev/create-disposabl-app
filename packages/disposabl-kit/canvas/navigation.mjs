export async function navigateViaCanvasBridge(opts) {
  const routeJson = JSON.stringify(opts.route);
  const forceJson = JSON.stringify(Boolean(opts.force));
  const navKey = `__disposablCanvasNav_${Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex")}`;
  const navKeyJson = JSON.stringify(navKey);
  const expr = `(() => { const b = globalThis.__disposablCanvasBridge; if (!b || typeof b.navigate !== "function") return { supported: false }; const get = typeof b.currentRoute === "function" ? () => b.currentRoute() : typeof b.getRoute === "function" ? () => b.getRoute() : null; const cur = get ? get() : undefined; const target = ${routeJson}; const match = (v) => v === target || (target === "/" && (v === "/" || v === "/index")); if (!${forceJson} && cur !== undefined && match(cur)) return { supported: true, skipped: true, done: true, ok: true, hasGetter: true }; const toOk = (res) => res === undefined ? true : Boolean(res && typeof res === "object" ? res.ok !== false : res); try { const res = b.navigate(target); if (res && typeof res.then === "function") { const k = ${navKeyJson}; globalThis[k] = { done: false, ok: false }; Promise.resolve(res).then((v) => { globalThis[k] = { done: true, ok: toOk(v) }; }, () => { globalThis[k] = { done: true, ok: false }; }); return { supported: true, skipped: false, pending: true, hasGetter: Boolean(get) }; } return { supported: true, skipped: false, done: true, ok: toOk(res), hasGetter: Boolean(get) }; } catch { return { supported: true, skipped: false, done: true, ok: false, hasGetter: Boolean(get) }; } })()`;
  const invoked = await opts.evalTenantJs(expr, 6_000);
  if (!invoked.ok) return { supported: false };
  const val = invoked.value;
  if (!val || typeof val !== "object" || val.supported !== true) {
    return { supported: false };
  }
  if (val.skipped) {
    return { supported: true, skipped: true };
  }
  const pollIntervalMs = opts.pollIntervalMs ?? 100;
  const maxPolls = opts.maxPolls ?? 24;

  if (val.pending) {
    const pollNavExpr = `(() => { const k = ${navKeyJson}; const r = globalThis[k]; if (!r || !r.done) return { done: false }; delete globalThis[k]; return r; })()`;
    const cleanupNavKey = () =>
      opts.evalTenantJs(`(delete globalThis[${navKeyJson}], true)`, 2_000).catch(() => {});
    let resolvedOk = null;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const polled = await opts.evalTenantJs(pollNavExpr, 4_000);
      if (!polled.ok) {
        await cleanupNavKey();
        return { supported: false };
      }
      const res = polled.value;
      if (res && typeof res === "object" && res.done) {
        resolvedOk = Boolean(res.ok);
        break;
      }
      if (attempt + 1 < maxPolls) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    if (resolvedOk === null) {
      await cleanupNavKey();
      return { supported: false };
    }
    if (!resolvedOk) return { supported: false };
  } else if (val.ok === false) {
    return { supported: false };
  }

  if (val.hasGetter) {
    const checkExpr = `(() => { const b = globalThis.__disposablCanvasBridge; const v = typeof b?.currentRoute === "function" ? b.currentRoute() : typeof b?.getRoute === "function" ? b.getRoute() : undefined; const target = ${routeJson}; return v === target || (target === "/" && (v === "/" || v === "/index")); })()`;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const checked = await opts.evalTenantJs(checkExpr, 4_000);
      if (checked.ok && checked.value === true) {
        return { supported: true, skipped: false };
      }
      if (attempt + 1 < maxPolls) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    return { supported: false };
  }
  await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  return { supported: true, skipped: false };
}
