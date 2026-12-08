import type { Result, Sources, Store } from './app.contract.d.ts';
import { appRequest } from './auth';
type StorageLike = { fs?: { readFile?: (path: string) => Promise<Uint8Array | ArrayBuffer> } };
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', json: 'application/json', pdf: 'application/pdf' };
const fail = (error: string): Result<'submitFeedback'> => ({ accepted: false, reportId: '', error });
async function readPicked(path: string, storage: unknown): Promise<ArrayBuffer> {
  const read = (storage as StorageLike | undefined)?.fs?.readFile;
  if (read) { const data = await read(path); return data instanceof Uint8Array ? new Uint8Array(data).buffer : data; }
  const res = await fetch(path);
  if (!res.ok) throw new Error('upload-failed');
  return res.arrayBuffer();
}
export const feedbackSources = {
  submitFeedback: async ([kind, message, entries, includeDiagnostics, route, platform, viewport], store: Store, storage: unknown): Promise<Result<'submitFeedback'>> => {
    try {
      const attachments: Array<{ storageId: string; filename: string; contentType: string }> = [];
      for (const entry of entries.slice(0, 5)) {
        const sep = entry.indexOf('\n');
        const filename = sep >= 0 ? entry.slice(0, sep) : entry, path = sep >= 0 ? entry.slice(sep + 1) : '';
        if (!filename || !path) continue;
        const { uploadUrl, maxBytes } = await appRequest<{ uploadUrl: string; maxBytes: number }>({ operation: 'uploadUrl' }, store, undefined, 'feedback');
        const bytes = await readPicked(path, storage);
        if (!bytes.byteLength || bytes.byteLength > maxBytes) return fail('attachment-too-large');
        const ct = MIME[filename.split('.').pop()?.toLowerCase() ?? ''] ?? 'text/plain';
        const up = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': ct }, body: new Blob([bytes], { type: ct }) });
        const { storageId } = up.ok ? (await up.json() as { storageId?: string }) : {};
        if (!storageId) return fail('upload-failed');
        attachments.push({ storageId, filename, contentType: ct });
      }
      const context = includeDiagnostics ? JSON.stringify({ route: route.split('?')[0], viewport }) : undefined;
      const res = await appRequest<{ accepted: boolean; reportId: string }>({
        operation: 'submit', kind: kind === 'feedback' ? 'feedback' : 'bug', source: 'human', platform, message,
        ...(context ? { context } : {}), ...(attachments.length ? { attachments } : {}),
      }, store, undefined, 'feedback');
      return { accepted: res.accepted === true, reportId: res.reportId ?? '', error: '' };
    } catch (e) { return fail(e instanceof Error && e.message === 'RATE_LIMITED' ? 'rate-limited' : 'submit-failed'); }
  },
} satisfies Pick<Sources, 'submitFeedback'>;
