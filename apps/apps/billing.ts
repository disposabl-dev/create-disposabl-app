import type { Result, Sources } from './app.contract.d.ts';
import { appRequest, authSources } from './auth';
declare global { function goToBilling(url: string): void; }
export const billingSources = {
  loadBilling: async (_, store) => ({ ...(await appRequest<Omit<Result<'loadBilling'>, 'web'>>({ operation: 'status' }, store, undefined, 'billing')), web: exactHost() === 'web' }),
  async startBilling([operation, offer], store) {
    const submit = () => appRequest<{ url: string }>({ operation, offer, requestId: crypto.randomUUID() }, store, undefined, 'billing');
    return submit().catch(async e => {
      if (!(e instanceof Error) || e.message !== 'SIGN_IN_REQUIRED' || !(await authSources.restoreSession([], store)).signedIn) throw e;
      return submit();
    });
  },
  openBilling([url]) {
    if (typeof goToBilling !== 'function') throw new Error('Billing requires the web app');
    goToBilling(url);
    return { ok: true };
  },
} satisfies Pick<Sources, 'loadBilling' | 'startBilling' | 'openBilling'>;
