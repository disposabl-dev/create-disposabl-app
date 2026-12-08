// Fast source-fingerprint planner for Ubuntu-built Windows x64 releases.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appInputs, ensureAppEntry } from './updates.mjs';

export function windowsFingerprint(env, exactRef, { dir = process.cwd(), generatedEntry = false } = {}) {
  const { fingerprint } = appInputs(env, exactRef, { dir, generatedEntry, platform: 'windows' });
  return createHash('sha256').update(JSON.stringify([fingerprint, env.CONVEX_ORIGIN ?? '', env.CONVEX_SITE_ORIGIN ?? ''])).digest('hex');
}

export const extractWindowsFingerprint = (releaseBody) => /\bwindows-fingerprint:([a-f0-9]{64})\b/.exec(String(releaseBody ?? ''))?.[1] ?? null;

export function findMatchingWindowsRelease(releases, fingerprint) {
  if (!Array.isArray(releases)) return null;
  for (const r of releases) {
    if (r?.draft || r?.prerelease || typeof r?.tag_name !== 'string' || !r.tag_name.startsWith('exact-windows-') || extractWindowsFingerprint(r.body) !== fingerprint) continue;
    const asset = r.assets?.find((a) => a?.name === 'app-windows-x64.zip' && a?.browser_download_url);
    if (asset) return { tag: r.tag_name, url: asset.browser_download_url };
  }
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [phase, ...extra] = process.argv.slice(2);
  if (phase !== 'plan' || extra.length) throw new Error('Expected: windows-deploy.mjs plan');
  const env = process.env, { EXACT_REF, CONVEX_ORIGIN, CONVEX_SITE_ORIGIN, GITHUB_REPOSITORY, GITHUB_SHA } = env;
  if (!/^[a-f0-9]{40}$/.test(EXACT_REF ?? '') || !/^[a-f0-9]{40}$/.test(GITHUB_SHA ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY ?? '') ||
      !/^wss:\/\/[a-z0-9.-]+$/.test(CONVEX_ORIGIN ?? '') || !/^https:\/\/[a-z0-9.-]+$/.test(CONVEX_SITE_ORIGIN ?? '')) {
    throw new Error('Missing pinned SDK, commit, repository or Convex origins for Windows planning');
  }
  const appDir = process.cwd(), manifest = JSON.parse(readFileSync(resolve(appDir, 'app.json'), 'utf8'));
  const fingerprint = windowsFingerprint(env, EXACT_REF, { dir: appDir, generatedEntry: ensureAppEntry(appDir, manifest) });
  let releases = [];
  try { releases = JSON.parse(execFileSync('gh', ['api', `repos/${GITHUB_REPOSITORY}/releases?per_page=30`], { env, encoding: 'utf8' })); } catch {}
  const existing = findMatchingWindowsRelease(releases, fingerprint);
  if (existing) {
    console.log(`windows already serves this source (${existing.tag}: ${existing.url})`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=false\nmode=current\n');
  } else {
    if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `EXACT_WINDOWS_FINGERPRINT=${fingerprint}\nEXACT_UPDATE_TRUST=production\nEXACT_VERSION=${manifest.version ?? '0.1.0'}\n`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=true\nmode=build\n');
    console.log(`windows requires a native cross-build (fingerprint ${fingerprint.slice(0, 12)})`);
  }
}
