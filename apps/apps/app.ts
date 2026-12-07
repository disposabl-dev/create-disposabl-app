// Apps: answers what app.contract asks for.
import type { Answer, Result, Sources, Store } from './app.contract.d.ts';
import { authGrants, authSources, webOrigin } from './auth';
import { billingSources } from './billing';
import { feedbackSources } from './feedback';
import { languages } from './locales.generated';
import { convex } from '@exact/convex';
import { getFunctionName, makeFunctionReference } from 'convex/server';
import { convexToJson, jsonToConvex } from 'convex/values';

const origin = import.meta.env.CONVEX_ORIGIN;
const prefsKey = 'disposabl.settings.prefs.v1';

declare global {
  var exactPlatformWeb: boolean | undefined;
  function submitMcpConsent(id: string, decision: string, userCode: string): void;
}

export const grants = `net.websocket ${origin}\nnet.fetch ${origin}\n${authGrants}\nsecret.keep ${prefsKey}
net.fetch https://itunes.apple.com`;

const client = convex(origin, { getFunctionName, convexToJson, jsonToConvex });
const getFeatures = makeFunctionReference<'query', Record<string, never>, Omit<Result<'loadAppFeatures'>, 'ready'>>('app:features');
const getMacUpdate = makeFunctionReference<'query', Record<string, never>, Result<'loadMacUpdate'>>('app:macUpdate');
const credentials = '/api/dashboard/api-keys';

function webRequest(path: string, body?: object) {
  if (exactHost() !== 'web') throw new Error('Requires the web app');
  const headers = new Headers({ 'X-Exact-Auth': '1' });
  if (body) headers.set('Content-Type', 'application/json');
  return fetch(new URL(path, authCallback()).href, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'include',
    redirect: 'error',
  });
}

async function changeCredentials(body: object): Promise<Result<'createKey'>> {
  const response = await webRequest(credentials, body);
  if (!response.ok) throw new Error('Could not update credentials');
  const result = await response.json();
  return { key: result.key ?? '' };
}

function readPrefs(store: Store): Result<'loadPrefs'> {
  const fallback = { appearance: 'system', accent: 'cobalt', haptics: true };
  const raw = store.get(prefsKey);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<Result<'loadPrefs'>>;
    return {
      appearance: parsed.appearance === 'light' || parsed.appearance === 'dark' ? parsed.appearance : 'system',
      accent: typeof parsed.accent === 'string' && parsed.accent !== '' ? parsed.accent : 'cobalt',
      haptics: typeof parsed.haptics === 'boolean' ? parsed.haptics : true,
    };
  } catch {
    return fallback;
  }
}

function displaySiteHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//, '');
  }
}

const sources: Sources = {
  ...authSources,
  ...billingSources,
  ...feedbackSources,
  loadPrefs: (_args, store) => readPrefs(store),
  savePrefs: ([appearance, accent, haptics], store) => {
    const next = { appearance, accent, haptics };
    store.set(prefsKey, JSON.stringify(next));
    return next;
  },
  loadSiteInfo: () => {
    const url = webOrigin();
    return { origin: url, host: displaySiteHost(url) };
  },
  loadMcpConsent: async ([id]) => {
    const response = await webRequest(`/api/mcp/consent?request=${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error('Could not load consent');
    return response.json();
  },
  decideMcpConsent: ([id, decision, userCode]) => {
    if (exactHost() !== 'web' || typeof submitMcpConsent !== 'function')
      throw new Error('Requires the top-level web app');
    submitMcpConsent(id, decision, userCode);
    return { ok: true };
  },
  listCredentials: async () => {
    const response = await webRequest(credentials);
    if (!response.ok) throw new Error('Could not load credentials');
    return response.json();
  },
  createKey: ([name, write]) => changeCredentials({ operation: 'create', name, write }),
  revokeConnection: ([id]) => changeCredentials({ operation: 'revoke', id }),
  loadChangelog: async () => {
    const empty = { appName: "", platforms: [], days: [], totalChanges: 0, markdown: "" };
    if (exactHost() !== "web") return empty;
    try {
      const response = await fetch(new URL("/changelog.json", authCallback()).href);
      return response.ok ? await response.json() : empty;
    } catch {
      return empty;
    }
  },
  locales: () => ({ choices: languages }),
  live: () => client.live(),
  loadAppFeatures: async ([rev]) => {
    const flags = await client.query(rev, getFeatures, {});
    const topLevelWeb = exactHost() === 'web' && globalThis.exactPlatformWeb === true;
    return { ...flags, ready: true, credentials: topLevelWeb && flags.credentials, consent: topLevelWeb && flags.consent };
  },
  loadMacUpdate: async ([rev, _checkSeq, currentBuild]) => {
    try {
      const latest = await client.query(rev, getMacUpdate, {});
      const current = Number.parseInt(currentBuild, 10);
      const newer = latest.available && Number.isFinite(current) && current > 0 && latest.buildNumber > current;
      return {
        available: newer,
        url: newer ? latest.url : '',
        buildNumber: latest.buildNumber,
      };
    } catch {
      return { available: false, url: '', buildNumber: 0 };
    }
  },
  sparkleState: (_args, _store, _storage, native) =>
    native?.available ? native.call({}) as Result<'sparkleState'> : { available: false, autoCheck: false, autoDownload: false },
  sparkleCheck: (_args, _store, _storage, native) =>
    native?.available ? native.call({ check: true }) as Result<'sparkleCheck'> : { available: false, autoCheck: false, autoDownload: false },
  sparkleSetAutoDownload: ([enabled], _store, _storage, native) =>
    native?.available ? native.call({ setAutoDownload: enabled }) as Result<'sparkleSetAutoDownload'> : { available: false, autoCheck: false, autoDownload: false },
};
export const answer: Answer = (source, args, store, storage, native) =>
  sources[source](args, store, storage, native);
