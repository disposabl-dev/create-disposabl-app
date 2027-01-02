export async function navigateViaCanvasBridge(opts) {
  const routeJson = JSON.stringify(opts.route);
  const forceJson = JSON.stringify(Boolean(opts.force));
  const navKey = `__disposablCanvasNav_${Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex")}`;
  const navKeyJson = JSON.stringify(navKey);
  const normHelper = `const norm = (s) => { if (typeof s !== "string") return ""; const h = s.indexOf("#"); const w = h >= 0 ? s.slice(0, h) : s; const q = w.indexOf("?"); const p = (q >= 0 ? w.slice(0, q) : w).replace(/\\/+/g, "/").replace(/\\/+$/, "") || "/"; const bp = p === "/index" ? "/" : p; const rawQ = q >= 0 ? w.slice(q + 1) : ""; if (!rawQ) return bp; const pairs = []; for (const part of rawQ.split("&")) { if (!part) continue; const eq = part.indexOf("="); const rk = eq >= 0 ? part.slice(0, eq) : part; const rv = eq >= 0 ? part.slice(eq + 1) : ""; try { const dk = decodeURIComponent(rk.replace(/\\+/g, " ")); const dv = decodeURIComponent(rv.replace(/\\+/g, " ")); pairs.push([dk, dv, encodeURIComponent(dk) + "=" + encodeURIComponent(dv)]); } catch { pairs.push([rk, rv, rk + "=" + rv]); } } pairs.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0); const qs = pairs.map((x) => x[2]).join("&"); return qs ? bp + "?" + qs : bp; };`;
  const expr = `(() => { const b = globalThis.__disposablCanvasBridge; if (!b || typeof b.navigate !== "function") return { supported: false }; const get = typeof b.currentRoute === "function" ? () => b.currentRoute() : typeof b.getRoute === "function" ? () => b.getRoute() : null; const cur = get ? get() : undefined; const target = ${routeJson}; ${normHelper} const match = (v) => norm(v) === norm(target); if (!${forceJson} && cur !== undefined && match(cur)) return { supported: true, skipped: true, done: true, ok: true, explicitOk: true, matched: true, hasGetter: true }; const toOk = (res) => res === undefined ? true : Boolean(res && typeof res === "object" ? res.ok !== false : res); try { const res = b.navigate(target); if (res && typeof res.then === "function") { const k = ${navKeyJson}; globalThis[k] = { done: false, ok: false }; Promise.resolve(res).then((v) => { const ok = toOk(v); const explicitOk = v !== undefined && ok; globalThis[k] = { done: true, ok, explicitOk, matched: explicitOk || Boolean(get && match(get())) }; }, () => { globalThis[k] = { done: true, ok: false, explicitOk: false, matched: false }; }); return { supported: true, skipped: false, pending: true, hasGetter: Boolean(get) }; } const ok = toOk(res); const explicitOk = res !== undefined && ok; return { supported: true, skipped: false, done: true, ok, explicitOk, matched: explicitOk || Boolean(get && match(get())), hasGetter: Boolean(get) }; } catch { return { supported: true, skipped: false, done: true, ok: false, explicitOk: false, matched: false, hasGetter: Boolean(get) }; } })()`;
  const invoked = await opts.evalTenantJs(expr, 6_000);
  if (!invoked.ok) return { supported: false };
  const val = invoked.value;
  if (!val || typeof val !== "object" || val.supported !== true) {
    return { supported: false };
  }
  if (val.skipped) {
    return { supported: true, skipped: true };
  }
  const pollIntervalMs = opts.pollIntervalMs ?? 200;
  const maxPolls = opts.maxPolls ?? 20;

  if (val.pending) {
    const pollNavExpr = `(() => { const k = ${navKeyJson}; const r = globalThis[k]; if (!r || !r.done) return { done: false }; delete globalThis[k]; return r; })()`;
    const cleanupNavKey = () =>
      opts.evalTenantJs(`(delete globalThis[${navKeyJson}], true)`, 2_000).catch(() => {});
    let resolved = null;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const polled = await opts.evalTenantJs(pollNavExpr, 4_000);
      if (!polled.ok) {
        await cleanupNavKey();
        return { supported: false };
      }
      const res = polled.value;
      if (res && typeof res === "object" && res.done) {
        resolved = res;
        break;
      }
      if (attempt + 1 < maxPolls)
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    if (!resolved) {
      await cleanupNavKey();
      return { supported: false };
    }
    if (!resolved.ok) return { supported: false };
    if (!val.hasGetter || resolved.matched || resolved.explicitOk) {
      return { supported: true, skipped: false };
    }
  } else if (val.ok === false) {
    return { supported: false };
  } else if (val.done && val.ok && (val.hasGetter ? val.matched : val.explicitOk)) {
    return { supported: true, skipped: false };
  }

  if (val.hasGetter) {
    const checkExpr = `(() => { const b = globalThis.__disposablCanvasBridge; const v = typeof b?.currentRoute === "function" ? b.currentRoute() : typeof b?.getRoute === "function" ? b.getRoute() : undefined; const target = ${routeJson}; ${normHelper} return norm(v) === norm(target); })()`;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const checked = await opts.evalTenantJs(checkExpr, 4_000);
      if (checked.ok && checked.value === true) {
        return { supported: true, skipped: false };
      }
      if (attempt + 1 < maxPolls)
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    return { supported: false };
  }
  await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  return { supported: true, skipped: false };
}
