import type { Result, Sources, Store } from './app.contract.d.ts';
import { jsonToConvex, type JSONValue, type Value } from 'convex/values';
const site = import.meta.env.CONVEX_SITE_ORIGIN ?? 'http://127.0.0.1:3211';
const nativeCallback = 'dev.disposabl.exact:/oauth/google', sessionKey = 'exact.auth.session', googleError = 'google-failed';
export const authGrants = [
  `net.fetch ${site}`, 'auth.session https://accounts.google.com',
  `auth.callback ${site}/.exact/auth/callback`, `auth.callback ${nativeCallback}`, `secret.keep ${sessionKey}`,
].join('\n');
export function webOrigin(): string {
  if (exactHost() === 'web') try { return new URL(authCallback()).origin; } catch {}
  return site.replace(/\/+$/, '');
}
declare global {
  function prepareAuthSession(): string | null;
  function cancelAuthSession(prepared: string): void;
}
type AuthReply = Result<'restoreSession'>;
type AuthResponse = { viewer: { name: string; email?: string; image?: string } | null; google: boolean; session?: string };
export async function appRequest<T>(body: object, store: Store, signal?: AbortSignal, route = 'auth'): Promise<T> {
  const web = exactHost() === 'web';
  const url = web ? new URL(`/api/${route}/web`, authCallback()).href : `${site}/api/${route}/native`;
  const headers = new Headers({ 'Content-Type': 'application/json', 'X-Exact-Auth': '1' });
  const session = web ? null : store.get(sessionKey);
  if (session) headers.set('X-Exact-Session', session);
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal });
  if (!res.ok) {
    const result = await res.json().catch(() => ({}));
    throw new Error(typeof result.error === 'string' ? result.error : 'UNAVAILABLE');
  }
  return res.json();
}
export const callPlatform = async <T extends Value>(operation: string, args: object, store: Store): Promise<T> =>
  jsonToConvex(await appRequest<JSONValue>({ operation, args }, store, undefined, 'platform')) as T;
function acceptSession(response: AuthResponse, store: Store): AuthReply {
  if (exactHost() === 'native') {
    if (response.session) store.set(sessionKey, response.session);
    else if (!response.viewer) store.forget(sessionKey);
  }
  const v = response.viewer;
  return { signedIn: v !== null, name: v?.name ?? '', email: v?.email ?? '', image: v?.image ?? '', google: response.google, error: '' };
}
const authFailure = (error: string): AuthReply => ({ signedIn: false, name: '', email: '', image: '', google: false, error });
const PASSWORD_ERRORS: Record<string, string> = {
  RATE_LIMITED: 'rate-limited', INVALID_CREDENTIALS: 'invalid-credentials', USERNAME_TAKEN: 'username-taken',
  PASSWORD_TOO_SHORT: 'password-short', PASSWORD_TOO_COMMON: 'password-common',
};
function passwordError(error: unknown, create: boolean): string {
  const code = error instanceof Error ? error.message : '';
  return PASSWORD_ERRORS[code] ?? (code.startsWith('USERNAME_') ? 'username-invalid' : code.startsWith('PASSWORD_') || code === 'INVALID_REQUEST' ? 'password-invalid' : create ? 'create-account' : 'sign-in');
}
async function runAuth(body: object, store: Store, fallback: string): Promise<AuthReply> {
  try { return acceptSession(await appRequest<AuthResponse>(body, store), store); } catch { return authFailure(fallback); }
}
let googleAttempt: AbortController | undefined;
let googleTicket: { code: string; state: string } | undefined;
async function openGoogleSession(store: Store): Promise<Result<'openGoogleSession'>> {
  const attempt = new AbortController();
  googleAttempt = attempt;
  googleTicket = undefined;
  let prepared: string | null = null;
  try {
    if (exactHost() === 'web' && typeof prepareAuthSession === 'function') prepared = prepareAuthSession();
    const callback = authCallback(), state = crypto.randomUUID();
    const started = await appRequest<{ redirect: string; state: string }>({ operation: 'googleStart', callbackState: state }, store, attempt.signal);
    if (attempt.signal.aborted) return { error: 'google-cancelled' };
    const options = { callback, state, prepared: prepared ?? undefined };
    const returned = new URL(await openAuthSession(started.redirect, options));
    if (attempt.signal.aborted) return { error: 'google-cancelled' };
    const code = returned.searchParams.get('convexAuthCode');
    if (!code || returned.searchParams.has('convexAuthError')) return { error: 'google-incomplete' };
    googleTicket = { code, state: started.state };
    return { error: '' };
  } catch (error) {
    return { error: attempt.signal.aborted || (error instanceof Error && 'status' in error && error.status === 499) ? 'google-cancelled' : googleError };
  } finally {
    if (googleAttempt === attempt) googleAttempt = undefined;
    if (prepared && typeof cancelAuthSession === 'function') cancelAuthSession(prepared);
  }
}
export const authSources = {
  restoreSession: (_args, store) => runAuth({ operation: 'status' }, store, 'session-check'),
  passwordSession: async ([username, password, create], store) => {
    try { return acceptSession(await appRequest<AuthResponse>({ operation: 'password', username, password, create }, store), store); }
    catch (error) { return authFailure(passwordError(error, create)); }
  },
  openGoogleSession: (_args, store) => openGoogleSession(store),
  cancelGoogleSession: () => { googleAttempt?.abort(); googleTicket = undefined; return { error: exactHost() === 'web' ? 'google-cancelled-web' : 'google-cancelled' }; },
  finishGoogleSession: (_args, store) => { const t = googleTicket; googleTicket = undefined; return t ? runAuth({ operation: 'googleComplete', ...t }, store, googleError) : authFailure(googleError); },
  signOut: (_args, store) => runAuth({ operation: 'signOut' }, store, 'sign-out'),
  deleteAccount: (_args, store) => runAuth({ operation: 'deleteAccount' }, store, 'delete-account'),
} satisfies Pick<Sources, 'restoreSession' | 'passwordSession' | 'openGoogleSession' | 'cancelGoogleSession' | 'finishGoogleSession' | 'signOut' | 'deleteAccount'>;
