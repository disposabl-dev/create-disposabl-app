import type { registerStaticRoutes } from "@convex-dev/static-hosting";

export type StaticHostingLike = Parameters<typeof registerStaticRoutes>[1];
export type CachedAsset = { etag?: string; storageUrl: string };
type QueryRunner = { runQuery: (fn: any, args: any) => Promise<any> };

export function boundedCache<K, V>(max: number, ttlMs?: number) {
  const map = new Map<K, { value: V; exp?: number }>();
  return {
    get(key: K): V | undefined {
      const entry = map.get(key);
      if (!entry) return undefined;
      if (entry.exp !== undefined && entry.exp <= Date.now()) {
        map.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key: K, value: V): V {
      if (map.has(key)) map.delete(key);
      else if (map.size >= max) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(key, ttlMs !== undefined ? { value, exp: Date.now() + ttlMs } : { value });
      return value;
    },
  };
}

export function createAssetLoader(hosting: StaticHostingLike, { max = 32, ttlMs = 15_000 } = {}) {
  const metaCache = boundedCache<string, CachedAsset>(max, ttlMs);
  const bodyCache = boundedCache<string, string>(max);
  const resolve = async (ctx: QueryRunner, path: string): Promise<CachedAsset | null> => {
    const cached = metaCache.get(path);
    if (cached) return cached;
    const resolved = await ctx.runQuery(hosting.lib.resolveAssetForHttp, {
      path,
      spaFallback: false,
    });
    return resolved?.storageUrl
      ? metaCache.set(path, { etag: resolved.etag, storageUrl: resolved.storageUrl })
      : null;
  };
  const readBody = async (asset: CachedAsset): Promise<string | null> => {
    const cached = asset.etag ? bodyCache.get(asset.etag) : undefined;
    if (cached !== undefined) return cached;
    const res = await fetch(asset.storageUrl);
    if (!res.ok) return null;
    const text = await res.text();
    return asset.etag ? bodyCache.set(asset.etag, text) : text;
  };
  const readText = async (ctx: QueryRunner, path: string): Promise<string | null> => {
    const asset = await resolve(ctx, path);
    return asset ? readBody(asset) : null;
  };
  return { resolve, readBody, readText };
}
