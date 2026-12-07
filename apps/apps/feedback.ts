import type { Result, Sources, Store } from './app.contract.d.ts';
import { appRequest } from './auth';

type StorageLike = { fs?: { readFile?: (path: string) => Promise<Uint8Array | ArrayBuffer> } };

async function readPicked(path: string, storage: unknown): Promise<ArrayBuffer> {
  const fs = (storage as StorageLike | undefined)?.fs;
  if (fs?.readFile) {
    const data = await fs.readFile(path);
    if (data instanceof Uint8Array) {
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      return copy.buffer;
    }
    return data;
  }
  const res = await fetch(path);
  if (!res.ok) throw new Error('upload-failed');
  return res.arrayBuffer();
}

function contentType(name: string): string {
  const n = name.toLowerCase();
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.webp')) return 'image/webp';
  if (n.endsWith('.json')) return 'application/json';
  if (n.endsWith('.pdf')) return 'application/pdf';
  return 'text/plain';
}

export const feedbackSources = {
  submitFeedback: async ([kind, message, entries, includeDiagnostics, route, platform, viewport], store: Store, storage: unknown): Promise<Result<'submitFeedback'>> => {
    try {
      const attachments: Array<{ storageId: string; filename: string; contentType: string }> = [];
      for (const entry of entries.slice(0, 5)) {
        const sep = entry.indexOf('\n');
        const filename = sep >= 0 ? entry.slice(0, sep) : entry;
        const path = sep >= 0 ? entry.slice(sep + 1) : '';
        if (!filename || !path) continue;
        const { uploadUrl, maxBytes } = await appRequest<{ uploadUrl: string; maxBytes: number }>({ operation: 'uploadUrl' }, store, undefined, 'feedback');
        const bytes = await readPicked(path, storage);
        if (!bytes.byteLength || bytes.byteLength > maxBytes) return { accepted: false, reportId: '', error: 'attachment-too-large' };
        const ct = contentType(filename);
        const up = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': ct }, body: new Blob([bytes], { type: ct }) });
        const { storageId } = up.ok ? (await up.json() as { storageId?: string }) : {};
        if (!storageId) return { accepted: false, reportId: '', error: 'upload-failed' };
        attachments.push({ storageId, filename, contentType: ct });
      }
      const context = includeDiagnostics ? JSON.stringify({ route: route.split('?')[0], viewport }) : undefined;
      const res = await appRequest<{ accepted: boolean; reportId: string }>({
        operation: 'submit', kind: kind === 'feedback' ? 'feedback' : 'bug', source: 'human', platform, message,
        ...(context ? { context } : {}),
        ...(attachments.length ? { attachments } : {}),
      }, store, undefined, 'feedback');
      return { accepted: res.accepted === true, reportId: res.reportId ?? '', error: '' };
    } catch (error) {
      return { accepted: false, reportId: '', error: error instanceof Error && error.message === 'RATE_LIMITED' ? 'rate-limited' : 'submit-failed' };
    }
  },
} satisfies Pick<Sources, 'submitFeedback'>;
