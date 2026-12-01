// Windows CI release builder with deterministic source-fingerprint skip and GitHub Releases publishing.
// Exact does not yet provide a Windows OTA update store (deploy.store.windows stays "0"), so fast
// iteration combines a 6-hour warm R2 Cargo/Hermes cache with source-fingerprint no-op skipping.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { reportPublish } from './report-publish.mjs';
import { appInputs, ensureAppEntry } from './updates.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function windowsFingerprint(env, exactRef, { dir = process.cwd(), generatedEntry = false } = {}) {
  const inputs = appInputs(env, exactRef, { dir, generatedEntry, platform: 'windows' });
  return sha256(JSON.stringify([
    inputs.fingerprint,
    env.CONVEX_ORIGIN ?? '',
    env.CONVEX_SITE_ORIGIN ?? '',
  ]));
}

export function extractWindowsFingerprint(releaseBody) {
  const match = /\bwindows-fingerprint:([a-f0-9]{64})\b/.exec(String(releaseBody ?? ''));
  return match?.[1] ?? null;
}

export function findMatchingWindowsRelease(releases, fingerprint) {
  if (!Array.isArray(releases)) return null;
  for (const release of releases) {
    if (release?.draft || release?.prerelease) continue;
    if (typeof release?.tag_name !== 'string' || !release.tag_name.startsWith('exact-windows-')) continue;
    if (extractWindowsFingerprint(release.body) !== fingerprint) continue;
    const asset = release.assets?.find((a) => a?.name === 'app-windows-x64.zip' && a?.browser_download_url);
    if (asset) return { tag: release.tag_name, url: asset.browser_download_url };
  }
  return null;
}

function listWindowsReleases(repo, env) {
  try {
    const out = execFileSync('gh', ['api', `repos/${repo}/releases?per_page=30`], { env, encoding: 'utf8' });
    return JSON.parse(out);
  } catch {
    return [];
  }
}

function zipDirectory(sourceDir, outZip) {
  mkdirSync(dirname(outZip), { recursive: true });
  rmSync(outZip, { force: true });
  if (process.platform === 'win32') {
    const esc = (s) => s.replaceAll("'", "''");
    execFileSync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Compress-Archive -Path '${esc(sourceDir)}\\*' -DestinationPath '${esc(outZip)}' -CompressionLevel Optimal -Force`,
    ], { stdio: 'inherit' });
  } else {
    execFileSync('zip', ['-q', '-r', outZip, '.'], { cwd: sourceDir, stdio: 'inherit' });
  }
}

async function main() {
  const env = { ...process.env };
  const publishKey = env.DISPOSABL_PUBLISH_KEY;
  const { EXACT, EXACT_REF, CONVEX_ORIGIN, CONVEX_SITE_ORIGIN, GITHUB_REPOSITORY, GITHUB_SHA, EXACT_BUILD_NUMBER, RUNNER_TEMP } = env;
  if (!EXACT || !/^[a-f0-9]{40}$/.test(EXACT_REF ?? '') || !/^[a-f0-9]{40}$/.test(GITHUB_SHA ?? '') ||
      !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY ?? '') || !/^wss:\/\/[a-z0-9.-]+$/.test(CONVEX_ORIGIN ?? '') ||
      !/^https:\/\/[a-z0-9.-]+$/.test(CONVEX_SITE_ORIGIN ?? '')) {
    throw new Error('Missing pinned SDK, commit, repository or Convex origins for Windows deploy');
  }
  if (!/^[1-9][0-9]{0,9}$/.test(EXACT_BUILD_NUMBER ?? '')) {
    throw new Error('Expected a numeric EXACT_BUILD_NUMBER');
  }

  const appDir = process.cwd();
  const manifest = JSON.parse(readFileSync(resolve(appDir, 'app.json'), 'utf8'));
  const version = manifest.version ?? '0.1.0';
  const generatedEntry = ensureAppEntry(appDir, manifest);
  const fingerprint = windowsFingerprint(env, EXACT_REF, { dir: appDir, generatedEntry });

  const existing = findMatchingWindowsRelease(listWindowsReleases(GITHUB_REPOSITORY, env), fingerprint);
  if (existing) {
    console.log(`windows already serves this source (${existing.tag}: ${existing.url})`);
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `[Install windows](${existing.url}) (unchanged, ${existing.tag})\n`);
    }
    return;
  }

  await reportPublish('windows', { status: 'building', mode: 'build', key: publishKey }).catch((err) => {
    console.warn('::warning::' + err.message);
  });

  try {
    const outRoot = resolve(RUNNER_TEMP ?? dirname(appDir), 'windows-artifacts');
    const distDir = resolve(outRoot, 'dist');
    const archivePath = resolve(outRoot, 'app-windows-x64.zip');
    rmSync(outRoot, { recursive: true, force: true });
    mkdirSync(distDir, { recursive: true });

    const buildEnv = {
      ...env,
      EXACT_UPDATE_TRUST: 'production',
      EXACT_VERSION: version,
    };
    delete buildEnv.DISPOSABL_PUBLISH_KEY;
    delete buildEnv.CONVEX_DEPLOY_KEY;

    const buildStdout = execFileSync(
      process.execPath,
      ['--no-env-file', 'exact.mjs', 'windows', '--release', '--out', distDir, '--json'],
      { cwd: appDir, env: buildEnv, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    );
    const lines = buildStdout.trim().split(/\r?\n/).filter(Boolean);
    const built = JSON.parse(lines.at(-1));
    if (!built?.path || !existsSync(built.path)) {
      throw new Error('Windows build did not produce an executable');
    }

    zipDirectory(distDir, archivePath);
    if (!existsSync(archivePath) || statSync(archivePath).size === 0) {
      throw new Error('Windows archive is missing or empty');
    }

    const tag = `exact-windows-v${version}-b${EXACT_BUILD_NUMBER}`;
    const notes = [
      `Automated Windows x64 release v${version} (build #${EXACT_BUILD_NUMBER}) from commit ${GITHUB_SHA}.`,
      '',
      `windows-fingerprint:${fingerprint}`,
    ].join('\n');

    const existsRelease = (() => {
      try {
        execFileSync('gh', ['release', 'view', tag, '-R', GITHUB_REPOSITORY], { env, stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    })();

    if (existsRelease) {
      execFileSync('gh', ['release', 'upload', tag, archivePath, '--clobber', '-R', GITHUB_REPOSITORY], { env, stdio: 'inherit' });
      execFileSync('gh', ['release', 'edit', tag, '--notes', notes, '-R', GITHUB_REPOSITORY], { env, stdio: 'inherit' });
    } else {
      execFileSync('gh', [
        'release', 'create', tag, archivePath,
        '-R', GITHUB_REPOSITORY,
        '--target', GITHUB_SHA,
        '--title', `Windows v${version} (#${EXACT_BUILD_NUMBER})`,
        '--notes', notes,
      ], { env, stdio: 'inherit' });
    }

    const releaseJson = JSON.parse(
      execFileSync('gh', ['release', 'view', tag, '-R', GITHUB_REPOSITORY, '--json', 'assets'], { env, encoding: 'utf8' }),
    );
    const asset = releaseJson.assets?.find((a) => a.name === 'app-windows-x64.zip');
    if (!asset?.url) throw new Error(`Missing uploaded Windows asset URL on release ${tag}`);

    if (RUNNER_TEMP) {
      writeFileSync(resolve(RUNNER_TEMP, 'installer-windows.json'), JSON.stringify({ url: asset.url }) + '\n');
    }
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `[Install windows](${asset.url})\n`);
    }

    await reportPublish('windows', { site: asset.url, status: 'done', mode: 'build', key: publishKey });
    console.log(`Published Windows release: ${asset.url}`);
  } catch (error) {
    await reportPublish('windows', { status: 'error', mode: 'build', key: publishKey }).catch(() => {});
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
