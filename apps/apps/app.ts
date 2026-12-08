// Apps: answers what app.contract asks for.
import type { Answer, Result, Sources, Store } from './app.contract.d.ts';
import { authGrants, authSources, webOrigin } from './auth';
import { billingSources } from './billing';
import { feedbackSources } from './feedback';
import { languages } from './locales.generated';
import { convex } from '@exact/convex';
import { getFunctionName, makeFunctionReference } from 'convex/server';
import { convexToJson, jsonToConvex } from 'convex/values';
const origin = import.meta.env.CONVEX_ORIGIN, prefsKey = 'disposabl.settings.prefs.v1', credentials = '/api/dashboard/api-keys';
const emptyNativeUpdate = { available: false, url: '', buildNumber: 0, channel: '', live: false };
const idleSparkle = { available: false, status: 'idle', availableVersion: '' };
const nativePlatforms = new Set(['ios', 'android', 'macos', 'linux', 'windows']);
declare global {
  var exactPlatformWeb: boolean | undefined;
  function submitMcpConsent(id: string, decision: string, userCode: string): void;
}
export const grants = `net.websocket ${origin}\nnet.fetch ${origin}\n${authGrants}\nsecret.keep ${prefsKey}\nnet.fetch https://itunes.apple.com`;
const client = convex(origin, { getFunctionName, convexToJson, jsonToConvex });
const getFeatures = makeFunctionReference<'query', Record<string, never>, Omit<Result<'loadAppFeatures'>, 'ready'>>('app:features');
const getNativeUpdate = makeFunctionReference<'query', { platform: 'ios' | 'android' | 'macos' | 'linux' | 'windows' }, Result<'loadNativeUpdate'>>('app:nativeUpdate');
async function webJson<T>(path: string, err: string, body?: object): Promise<T> {
  if (exactHost() !== 'web') throw new Error('Requires the web app');
  const headers = new Headers({ 'X-Exact-Auth': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) });
  const res = await fetch(new URL(path, authCallback()).href, {
    method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, credentials: 'include', redirect: 'error',
  });
  if (!res.ok) throw new Error(err);
  return res.json();
}
const changeCredentials = async (body: object): Promise<Result<'createKey'>> =>
  ({ key: (await webJson<{ key?: string }>(credentials, 'Could not update credentials', body)).key ?? '' });
function readPrefs(store: Store): Result<'loadPrefs'> {
  try {
    const p = JSON.parse(store.get(prefsKey) ?? '') as Partial<Result<'loadPrefs'>>;
    return {
      appearance: p.appearance === 'light' || p.appearance === 'dark' ? p.appearance : 'system',
      accent: typeof p.accent === 'string' && p.accent ? p.accent : 'cobalt',
      haptics: typeof p.haptics === 'boolean' ? p.haptics : true,
    };
  } catch { return { appearance: 'system', accent: 'cobalt', haptics: true }; }
}
const sources: Sources = {
  ...authSources, ...billingSources, ...feedbackSources,
  loadPrefs: (_args, store) => readPrefs(store),
  savePrefs: ([appearance, accent, haptics], store) => { const next = { appearance, accent, haptics }; store.set(prefsKey, JSON.stringify(next)); return next; },
  loadSiteInfo: () => { const url = webOrigin(); let host = url.replace(/^https?:\/\//, ''); try { host = new URL(url).host; } catch {} return { origin: url, host }; },
  loadMcpConsent: ([id]) => webJson(`/api/mcp/consent?request=${encodeURIComponent(id)}`, 'Could not load consent'),
  decideMcpConsent: ([id, decision, userCode]) => {
    if (exactHost() !== 'web' || typeof submitMcpConsent !== 'function') throw new Error('Requires the top-level web app');
    submitMcpConsent(id, decision, userCode);
    return { ok: true };
  },
  listCredentials: () => webJson(credentials, 'Could not load credentials'),
  createKey: ([name, write]) => changeCredentials({ operation: 'create', name, write }),
  revokeConnection: ([id]) => changeCredentials({ operation: 'revoke', id }),
  loadChangelog: async () => {
    const empty = { appName: '', platforms: [], days: [], totalChanges: 0, markdown: '' };
    if (exactHost() !== 'web') return empty;
    try { const res = await fetch(new URL('/changelog.json', authCallback()).href); return res.ok ? await res.json() : empty; } catch { return empty; }
  },
  locales: () => ({ choices: languages }),
  live: () => client.live(),
  loadAppFeatures: async ([rev]) => {
    const flags = await client.query(rev, getFeatures, {}), top = exactHost() === 'web' && globalThis.exactPlatformWeb === true;
    return { ...flags, ready: true, credentials: top && flags.credentials, consent: top && flags.consent };
  },
  loadNativeUpdate: async ([rev, _seq, platform, currentBuild]) => {
    if (!nativePlatforms.has(platform)) return emptyNativeUpdate;
    try {
      const latest = await client.query(rev, getNativeUpdate, { platform: platform as 'ios' | 'android' | 'macos' | 'linux' | 'windows' });
      const current = Number.parseInt(currentBuild, 10), newer = latest.available && Number.isFinite(current) && current > 0 && latest.buildNumber > current;
      return { available: newer, url: newer ? latest.url : '', buildNumber: latest.buildNumber, channel: latest.channel, live: latest.live };
    } catch { return emptyNativeUpdate; }
  },
  sparkleState: (_a, _s, _st, native) => native?.available ? native.call({}) as Result<'sparkleState'> : idleSparkle,
  sparkleCheck: (_a, _s, _st, native) => native?.available ? native.call({ check: true }) as Result<'sparkleCheck'> : idleSparkle,
};
export const answer: Answer = (source, args, store, storage, native) => sources[source](args, store, storage, native);
