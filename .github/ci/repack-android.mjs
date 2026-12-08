#!/usr/bin/env bun
// Fast zero-Cargo/Gradle Android APK repack for standard Exact TypeScript apps (exit 3 = fallback).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { checkBaseRefusals, exec, makeTimer, parseRepackArgs, refuse, runBeforeBuild, runRepackMain, writeReceipt } from './repack-common.mjs';

const args = process.argv.slice(2), bakeLibrary = 'libexactbaked.so';
const { at, appArg } = parseRepackArgs(args, ['--base', '--base-manifest', '--bake-bin', '--out', '--abis', '--keystore', '--ks-pass', '--ks-alias', '--build-tools', '--platform-jar', '--version-code']);
const opt = (flag, envKey) => { const v = at(flag) ?? (envKey && process.env[envKey]); return v ? resolve(v) : null; };
const baseApk = opt('--base'), baseManifest = opt('--base-manifest'), bakeBin = opt('--bake-bin', 'EXACT_BAKE_TOOL'), outApk = opt('--out'), keystore = opt('--keystore', 'EXACT_KEYSTORE');
const abis = (at('--abis') ?? 'arm64-v8a').split(',').filter(Boolean), versionCode = at('--version-code') ?? process.env.EXACT_BUILD_NUMBER ?? '1';
const ksPass = at('--ks-pass') ?? process.env.EXACT_KEYSTORE_PASSWORD ?? '', ksAlias = at('--ks-alias') ?? process.env.EXACT_KEY_ALIAS ?? 'android';
const baseReceiptFile = baseApk && resolve(dirname(baseApk), baseApk.endsWith('/android-x86_64-repack-base.apk') ? 'android-x86_64-base-compat.json' : 'android-base-compat.json');
const baseDigest = () => createHash('sha256').update(readFileSync(baseApk)).digest('hex');

function verifySplitBake() {
  if (!baseApk || !abis.length) throw new Error('A base APK and at least one ABI are required.');
  for (const abi of abis) {
    const entry = (n) => spawnSync('unzip', ['-p', baseApk, `lib/${abi}/${n}`], { maxBuffer: 128 * 1024 * 1024 });
    const canvas = entry('libexactcanvas.so'), bake = entry(bakeLibrary);
    if (canvas.status !== 0 || !canvas.stdout?.includes(Buffer.from(bakeLibrary)) || bake.status !== 0 || !bake.stdout?.length) refuse(`the Android base does not contain a usable split-bake host for ABI ${abi}; use a base built for that ABI`);
  }
}

if (args.includes('--verify-base')) {
  await runRepackMain(() => {
    verifySplitBake();
    if (at('--built-compat')) {
      const compat = JSON.parse(readFileSync(at('--built-compat'), 'utf8')), linked = compat.inputs?.linked;
      if (compat.inputs?.platform !== 'android' || compat.embedded?.trust !== 'production' || !Array.isArray(linked) || !linked.includes('sqlite')) throw new Error('The Android base build has no production receipt with SQLite support.');
      writeFileSync(baseReceiptFile, JSON.stringify({ exact: process.env.EXACT_REF, sha256: baseDigest(), linked }) + '\n');
    }
    console.log('Verified Android split-bake base');
  });
  process.exit(0);
}

if (!baseApk || !baseManifest || !bakeBin || !outApk || !appArg) throw new Error('usage: repack-android.mjs --base <apk> --base-manifest <xml> --bake-bin <bin> --out <apk> [--abis arm64-v8a] <app-dir>');
const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');

const [{ resolveApp, gpuModules }, { ANDROID_ABIS, androidSdk, androidToolchainEnv, assertAndroidReleaseReceipt, stageAndroidBake }, { androidIcons }] = await Promise.all(
  ['scripts/app.mjs', 'scripts/android-abi.mjs', 'scripts/agent-android.mjs'].map((p) => import(`${EXACT}/${p}`)),
);
const highestDir = (p, f = () => true) => { const e = existsSync(p) ? readdirSync(p).filter(f).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : []; return e.length ? resolve(p, e.at(-1)) : null; };
const launcherResource = (res) => { const l = res.split(/\r?\n/), i = l.findIndex((x) => /^\s*resource 0x[0-9a-f]+ mipmap\/exact_icon\s*$/.test(x)); return i >= 0 && !/^\s*\(/.test(l[i + 2] ?? '') ? /^\s*\(xxxhdpi\) \(file\) (res\/[A-Za-z0-9_.\/-]+\.png) type=PNG\s*$/.exec(l[i + 1] ?? '')?.[1] : undefined; };
const sdkRoot = androidSdk(process.env), buildTools = opt('--build-tools') ?? highestDir(resolve(sdkRoot, 'build-tools'), (v) => /^\d+\.\d+\.\d+$/.test(v));
const platformDir = at('--platform-jar') ? null : highestDir(resolve(sdkRoot, 'platforms'), (v) => /^android-\d/.test(v) && existsSync(resolve(sdkRoot, 'platforms', v, 'android.jar')));
const platformJar = opt('--platform-jar') ?? (platformDir && resolve(platformDir, 'android.jar'));
if (!buildTools || !existsSync(resolve(buildTools, 'aapt2'))) throw new Error(`Missing Android build-tools (aapt2) under ${sdkRoot}`);
if (!platformJar || !existsSync(platformJar)) throw new Error(`Missing android.jar under ${sdkRoot}/platforms`);

const OPTIONAL_JNI = [['barcode-detection', ['libbarhopper_v3.so']], ['face-detection', ['libface_detector_v2_jni.so']], ['text-detection', ['libmlkit_google_ocr_pipeline.so']], ['translation', ['libtranslate_jni.so', 'liblanguage_id_l2c_jni.so']]];
const KEEP_BASE_PERMS = new Set(['android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE']);
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

await runRepackMain(async () => {
  const timer = makeTimer();
  verifySplitBake();
  if (!existsSync(baseReceiptFile)) refuse('the Android base has no record of its linked capabilities');
  const baseReceipt = JSON.parse(readFileSync(baseReceiptFile, 'utf8'));
  if (baseReceipt.sha256 !== baseDigest() || !Array.isArray(baseReceipt.linked) || (process.env.EXACT_REF && baseReceipt.exact !== process.env.EXACT_REF)) refuse('the Android base capability receipt does not match the installed kit');

  const app = resolveApp(resolve(appArg));
  checkBaseRefusals(app, gpuModules, 'Android');
  if (app.manifest?.host?.android?.maven?.length) refuse('custom Maven dependencies require a full Gradle build');
  if (app.manifest?.widgets?.some((w) => !w.family || String(w.family).startsWith('system'))) refuse('Android home-screen widgets require a full Gradle build');
  if (app.manifest?.share_target) refuse('Android share_target activity requires a full Gradle build');
  runBeforeBuild(app);
  const nativeModules = resolve(app.dir, process.env.ORG_GRADLE_PROJECT_modulesDir || 'modules/android');
  if (existsSync(nativeModules) && !new Bun.Glob('**/*.{kt,kts,java}').scanSync({ cwd: nativeModules, dot: true, followSymlinks: true }).next().done) refuse('custom Android module sources require a full Gradle build');

  const pkgId = app.manifest?.host?.android?.id ?? app.id, work = mkdtempSync(resolve(tmpdir(), 'exact-android-repack-'));
  try {
    const bakeOut = resolve(work, 'baked'), primaryTriple = ANDROID_ABIS[abis[0]];
    mkdirSync(bakeOut, { recursive: true });
    const bakeEnv = { ...process.env, EXACT_UPDATE_TRUST: process.env.EXACT_UPDATE_TRUST ?? 'development', EXACT_ANDROID_BAKE_LIBRARY: bakeLibrary, CARGO_CFG_TARGET_OS: 'android', EXACT_BAKED: bakeOut, EXACT_RUST_BAKE: '1' };
    exec(bakeBin, [app.dir, '--cargo', 'linux', primaryTriple, bakeOut], { cwd: EXACT, env: bakeEnv, maxBuffer: 32 * 1024 * 1024 });
    timer.mark('bake');

    const baseExtPath = resolve(dirname(baseApk), 'android-base-extensions.json'), baseExts = new Set(existsSync(baseExtPath) ? JSON.parse(readFileSync(baseExtPath, 'utf8')) : []), usedAndroidExts = new Set();
    if (existsSync(resolve(bakeOut, 'artifacts.json'))) {
      const exts = JSON.parse(readFileSync(resolve(bakeOut, 'artifacts.json'), 'utf8')).extensions ?? {};
      if (Object.keys(exts).length) {
        const bound = (await import(`${EXACT}/js/bake/src/typescript.mjs`)).androidImplementations(app.dir, exts);
        bound.forEach((x) => usedAndroidExts.add(x.extension));
        const unsupported = bound.filter((x) => !baseExts.has(x.extension));
        if (unsupported.length) refuse(`native Android extensions (${unsupported.map((x) => x.extension).join(', ')}) are not in the universal base; falling back to full Gradle build`);
      }
    }

    const apkDir = resolve(work, 'apk'), iconDir = resolve(work, 'icons');
    exec('unzip', ['-q', '-o', baseApk, '-d', apkDir]);
    const icons = androidIcons(app.manifest, app.dir, iconDir);
    if (icons.banner) refuse('a custom Android TV banner requires a full Gradle build');
    if (icons.icon) {
      const launcher = resolve(iconDir, 'mipmap-xxxhdpi/exact_icon.png');
      if (!existsSync(launcher)) refuse('an adaptive Android icon requires a full Gradle build');
      const table = spawnSync(resolve(buildTools, 'aapt2'), ['dump', 'resources', baseApk], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      const resource = table.status === 0 && launcherResource(table.stdout);
      if (!resource || !readFileSync(baseManifest, 'utf8').includes('android:icon="@mipmap/exact_icon"')) refuse('the Android base does not have a compatible launcher resource');
      const dest = resolve(apkDir, resource);
      if (!dest.startsWith(resolve(apkDir, 'res') + '/') || !existsSync(dest)) refuse('the Android base launcher resource is missing');
      cpSync(launcher, dest);
      timer.mark('launcher_icon');
    }

    const metaInf = resolve(apkDir, 'META-INF'), jniDir = resolve(apkDir, 'lib');
    if (existsSync(metaInf)) for (const f of readdirSync(metaInf)) if (/^(MANIFEST\.MF|.*\.(SF|RSA|DSA|EC))$/i.test(f)) rmSync(resolve(metaInf, f), { force: true });
    rmSync(resolve(apkDir, 'assets/app'), { recursive: true, force: true });
    if (existsSync(jniDir)) for (const abi of readdirSync(jniDir)) {
      if (!abis.includes(abi)) { rmSync(resolve(jniDir, abi), { recursive: true, force: true }); continue; }
      for (const [ext, libs] of OPTIONAL_JNI) if (!usedAndroidExts.has(ext)) for (const so of libs) rmSync(resolve(jniDir, abi, so), { force: true });
    }

    const compat = JSON.parse(readFileSync(resolve(bakeOut, 'compat.json'), 'utf8'));
    if (compat.inputs?.platform !== 'android' || compat.inputs?.app !== app.id || compat.target !== primaryTriple) throw new Error('The Android bake names a different platform, app or target');
    if (bakeEnv.EXACT_UPDATE_TRUST === 'production') assertAndroidReleaseReceipt(compat, false);
    const linked = new Set(baseReceipt.linked), required = compat.inputs.linked;
    if (!Array.isArray(required)) refuse('the Android bake does not name its required native capabilities');
    const missing = required.filter((cap) => !linked.has(cap));
    if (missing.length) refuse(`the Android base does not link ${missing.join(', ')}`);
    for (const abi of abis) {
      const triple = ANDROID_ABIS[abi], abiDir = resolve(jniDir, abi);
      mkdirSync(abiDir, { recursive: true });
      stageAndroidBake(bakeOut, abiDir, androidToolchainEnv(process.env, process.platform, 28, triple), triple, [], bakeLibrary, compat);
    }
    if (existsSync(resolve(app.dir, 'assets'))) { mkdirSync(resolve(apkDir, 'assets/app'), { recursive: true }); cpSync(resolve(app.dir, 'assets'), resolve(apkDir, 'assets/app/assets'), { recursive: true }); }
    timer.mark('elf_copy');

    const extraPerms = [...new Set([...(compat.reach?.android ?? []), ...(existsSync(resolve(bakeOut, 'permissions.txt')) ? readFileSync(resolve(bakeOut, 'permissions.txt'), 'utf8').split('\n').filter(Boolean) : []), ...(app.manifest?.host?.android?.permissions ?? [])])];
    const versionName = app.manifest.version ?? process.env.EXACT_VERSION ?? '1.0.0';
    let xml = readFileSync(baseManifest, 'utf8');
    const basePkg = /package="([^"]+)"/.exec(xml)?.[1] ?? 'dev.disposabl.templatebase';
    xml = xml.replace(/^[ \t]*<uses-permission(?:-sdk-23)?\b[^>]*android:name="([^"]+)"[^>]*\/>\r?\n?/gm, (l, n) => (KEEP_BASE_PERMS.has(n) || n.endsWith('.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION') ? l : ''))
      .replaceAll(`${basePkg}.`, `${pkgId}.`).replace(/android:label="[^"]*"/, `android:label="${xmlEsc(app.displayName)}"`)
      .replace(/\bandroid:versionCode="[^"]*"/, `android:versionCode="${String(versionCode)}"`).replace(/\bandroid:versionName="[^"]*"/, `android:versionName="${xmlEsc(versionName)}"`);
    for (const perm of extraPerms) if (!xml.includes(`android:name="${perm}"`)) xml = xml.replace('<application', `    <uses-permission android:name="${perm}" />\n    <application`);
    const callbacks = (compat.reach?.auth?.callbacks ?? []).filter((cb) => !/^https?:\/\//.test(cb));
    if (callbacks.length) {
      const filters = callbacks.map((cb) => { const u = new URL(cb); return `        <intent-filter><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/><data android:scheme="${u.protocol.slice(0, -1)}"${u.hostname ? ` android:host="${u.hostname}"` : ''}${u.pathname && u.pathname !== '/' ? ` android:path="${u.pathname}"` : ''}/></intent-filter>`; }).join('\n');
      xml = xml.replace('</activity>', `${filters}\n        </activity>`);
    }
    const manPath = resolve(work, 'AndroidManifest.xml'), stubApk = resolve(work, 'manifest-only.apk'), unaligned = resolve(work, 'unaligned.apk'), aligned = resolve(work, 'aligned.apk');
    writeFileSync(manPath, xml);
    exec(resolve(buildTools, 'aapt2'), ['link', '-I', platformJar, '-I', baseApk, '--manifest', manPath, '--rename-manifest-package', pkgId, '--version-code', String(versionCode), '--version-name', String(versionName), '--auto-add-overlay', '-o', stubApk]);
    exec('unzip', ['-q', '-o', stubApk, 'AndroidManifest.xml', '-d', apkDir]);
    timer.mark('manifest');

    const stored = [...(existsSync(resolve(apkDir, 'resources.arsc')) ? ['resources.arsc'] : []), ...abis.flatMap((abi) => readdirSync(resolve(apkDir, 'lib', abi)).map((so) => `lib/${abi}/${so}`))];
    exec('zip', ['-q', '-0', unaligned, ...stored], { cwd: apkDir });
    exec('zip', ['-q', '-1', '-r', unaligned, '.', '-x', 'resources.arsc', '-x', 'lib/*'], { cwd: apkDir });
    timer.mark('zip');

    exec(resolve(buildTools, 'zipalign'), ['-P', '16', '-f', '4', unaligned, aligned]);
    let signKs = keystore, signPass = ksPass, signAlias = ksAlias;
    if (!signKs) {
      signKs = resolve(work, 'ephemeral.p12'); signPass = 'android'; signAlias = 'android';
      exec('keytool', ['-genkeypair', '-noprompt', '-storetype', 'PKCS12', '-keystore', signKs, '-storepass', signPass, '-keypass', signPass, '-alias', signAlias, '-keyalg', 'RSA', '-keysize', '2048', '-dname', 'CN=Disposabl', '-validity', '365']);
    }
    mkdirSync(dirname(outApk), { recursive: true });
    exec(resolve(buildTools, 'apksigner'), ['sign', '--ks', signKs, '--ks-pass', `pass:${signPass}`, '--ks-key-alias', signAlias, '--out', outApk, aligned]);
    exec(resolve(buildTools, 'apksigner'), ['verify', outApk]);
    timer.mark('align_sign');
    if (bakeEnv.EXACT_UPDATE_TRUST === 'production') await writeReceipt({ app, platform: 'android', target: primaryTriple, bakedDir: bakeOut, artifactPath: outApk, env: bakeEnv });
    console.log(`android repack: ${outApk} (${timer.summary()})`);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
