#!/usr/bin/env bun
// Fast zero-Cargo/Swift macOS .app -> .zip repack using Exact's __TEXT linked sections (exit 3 = fallback).
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { checkBaseRefusals, exec, makeTimer, parseRepackArgs, refuse, runBeforeBuild, runRepackMain, writeReceipt } from './repack-common.mjs';

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');
const [{ resolveApp, appleExecutableName, bakeOutput, bakeWatchEnv, developmentBuildEnv, gpuModules }, { bakeOutside, bakedEntryAssets }, { withHostDeployment, HOST_MACOS }, { fitLinkedSections, readLinkedSections }, { nativeExtras }, { appleCargo }, { copyAppleStaticTrees }, { appIcon, appleAssets, bakedAssetInputs }, { spawnSync: appleSpawn }] = await Promise.all(
  ['scripts/app.mjs', 'scripts/linked-plan.mjs', 'scripts/filesystem.mjs', 'host/apple/sections.mjs', 'host/apple/native-extras.mjs', 'scripts/cargo-check.mjs', 'host/apple/build.mjs', 'host/apple/assets.mjs', 'host/apple/toolchain.mjs'].map((p) => import(`${EXACT}/${p}`)),
);
const { at, appArg } = parseRepackArgs(process.argv.slice(2), ['--base', '--zip']);
const baseApp = at('--base') && resolve(at('--base')), outZip = at('--zip') && resolve(at('--zip'));
if (!baseApp || !outZip || !appArg) throw new Error('usage: repack-macos.mjs --base <TemplateBase.app> --zip <out.zip> <app-dir>');

const tool = (cmd, cmdArgs, opts = {}) => { const r = appleSpawn(...appleCargo(cmd, cmdArgs, { cwd: EXACT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...opts })); if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs[0] ?? ''} failed: ${(r.stderr ?? '').trim().slice(-1000)}`); return r; };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const GRANT_USAGE = [
  ['device.camera', 'NSCameraUsageDescription', 'uses the camera.'], ['device.microphone', 'NSMicrophoneUsageDescription', 'uses the microphone.'],
  ['device.speech-recognition', 'NSSpeechRecognitionUsageDescription', 'uses speech recognition.'], ['device.geolocation', 'NSLocationWhenInUseUsageDescription', 'uses your location.'],
  ['device.contacts', 'NSContactsUsageDescription', 'accesses contacts.'], ['device.calendar', 'NSCalendarsUsageDescription', 'accesses calendar events.'], ['device.photos', 'NSPhotoLibraryUsageDescription', 'accesses photos.'],
];

await runRepackMain(async () => {
  const timer = makeTimer(), app = resolveApp(resolve(appArg)), TARGET = 'aarch64-apple-darwin';
  checkBaseRefusals(app, gpuModules, 'macOS');
  if (existsSync(resolve(app.dir, 'library')) || app.manifest.library) refuse('a package framework builds in full');
  if (app.manifest?.host?.macos?.presenter === 'painted') refuse('painted macOS presenter builds in full');
  if (app.manifest?.widgets?.length) refuse('macOS widgets build in full');
  if (existsSync(resolve(app.dir, 'modules/apple'))) refuse('custom Apple Swift modules require a full macOS build');

  let sparkleBaseMatched = false;
  const macModulesDir = resolve(app.dir, 'macos/modules');
  if (existsSync(macModulesDir)) {
    const updatesPath = resolve(macModulesDir, 'Updates.swift'), baseHashPath = resolve(baseApp, 'Contents/Resources/sparkle-module.sha256');
    sparkleBaseMatched = readdirSync(macModulesDir).filter((n) => !n.startsWith('.')).every((n) => n === 'Updates.swift' || n === 'Sparkle.xcframework') &&
      existsSync(updatesPath) && existsSync(resolve(baseApp, 'Contents/Frameworks/Sparkle.framework/Sparkle')) && existsSync(baseHashPath) &&
      createHash('sha256').update(readFileSync(updatesPath)).digest('hex') === readFileSync(baseHashPath, 'utf8').trim();
    if (!sparkleBaseMatched) refuse('custom macOS Swift modules require a full macOS build');
  }

  runBeforeBuild(app);
  const sdk = tool('xcrun', ['--sdk', 'macosx', '--show-sdk-path']).stdout.trim(), trust = process.env.EXACT_UPDATE_TRUST || 'development';
  const env = withHostDeployment({ ...process.env, ...(trust === 'production' ? {} : developmentBuildEnv()), EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, EXACT_APPLE_LINK: 'all', EXACT_UPDATE_TRUST: trust });
  env.CARGO_TARGET_DIR = app.target; env.EXACT_BAKE_OUTPUT = bakeOutput(app, env);
  mkdirSync(env.EXACT_BAKE_OUTPUT, { recursive: true }); Object.assign(env, bakeWatchEnv(app));

  const baked = bakeOutside(app, 'macos', TARGET, env, undefined, { toolBuilt: true });
  const plan = readFileSync(resolve(baked, 'app.plan')), compatText = readFileSync(resolve(baked, 'compat.json')), compat = JSON.parse(compatText);
  const bytecode = existsSync(resolve(baked, 'app.hbc')) ? readFileSync(resolve(baked, 'app.hbc')) : refuse('bake produced no app.hbc');
  const graph = JSON.parse(readFileSync(resolve(baked, 'artifacts.json'), 'utf8'));
  timer.mark('bake');

  const baseReceiptPath = resolve(baseApp, 'Contents/Resources/receipt.json'), baseExtPath = resolve(dirname(baseApp), 'macos-base-extensions.json');
  const baseExts = new Set(existsSync(baseExtPath) ? JSON.parse(readFileSync(baseExtPath, 'utf8')) : []);
  if (existsSync(baseReceiptPath)) {
    const baseReceipt = JSON.parse(readFileSync(baseReceiptPath, 'utf8'));
    if (baseReceipt.build?.nativeExtras && baseReceipt.build.nativeExtras !== nativeExtras(app, 'macos', graph.extensions, graph.contractSources)) {
      const mods = app.modulesFor('macos'), impls = (await import(`${EXACT}/js/bake/src/typescript.mjs`)).appleImplementations(app.dir, 'macos', graph.extensions ?? {}, graph.contractSources ?? []);
      const hasCustomSwift = (!sparkleBaseMatched && ((mods.apple?.length ?? 0) > 0 || (mods.frameworks?.length ?? 0) > 0)) || existsSync(resolve(app.dir, 'app.forma')) || Boolean(app.manifest?.data?.length);
      const unknownExt = impls.find((x) => !baseExts.has(x.extension))?.extension;
      if (hasCustomSwift || unknownExt || !baseExts.size) refuse(unknownExt ? `extension ${unknownExt} is not pre-compiled in the universal macOS base` : 'custom Swift/forma/data inputs require a full build');
    }
  }

  const work = mkdtempSync(resolve(tmpdir(), 'exact-mac-repack-'));
  try {
    const exe = appleExecutableName(app, false), bundleName = `${exe}.app`, bundle = resolve(work, bundleName);
    cpSync(baseApp, bundle, { recursive: true, verbatimSymlinks: true });
    const contents = resolve(bundle, 'Contents'), macosDir = resolve(contents, 'MacOS'), resDir = resolve(contents, 'Resources');
    let plist = readFileSync(resolve(contents, 'Info.plist'), 'utf8');
    const baseExe = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? readdirSync(macosDir).find((f) => !f.endsWith('.dylib'));
    if (!baseExe || !existsSync(resolve(macosDir, baseExe))) throw new Error(`Base macOS bundle missing executable ${baseExe}`);
    if (baseExe !== exe) renameSync(resolve(macosDir, baseExe), resolve(macosDir, exe));
    timer.mark('copy');

    try { fitLinkedSections(resolve(macosDir, exe), { plan, compat: compatText, bytecode }, { renewUuid: true }); } catch (error) {
      if (error.code === 'EXACT_SECTION_ROOM') refuse(`plan outgrew reserved __TEXT room (${error.message})`); throw error;
    }
    if (JSON.parse(readLinkedSections(resolve(macosDir, exe)).compat.toString('utf8')).inputs?.app !== app.id) throw new Error('fitted macOS executable compat mismatch');
    timer.mark('sections');

    mkdirSync(resDir, { recursive: true });
    for (const d of ['assets', 'deck']) rmSync(resolve(resDir, d), { recursive: true, force: true });
    copyAppleStaticTrees(app.dir, resDir, [['assets', 'assets'], ['deck', 'deck']]);
    for (const card of bakedEntryAssets(compat)) { const t = resolve(resDir, card.name); mkdirSync(dirname(t), { recursive: true }); writeFileSync(t, readFileSync(resolve(baked, card.name))); }
    const icon = appIcon(app, resDir, 'macos');
    appleAssets(app, resDir, { platform: 'macos', device: false, catalog: false, ...bakedAssetInputs(graph) });

    const setPlistKey = (k, valXml) => {
      const entry = `\t<key>${esc(k)}</key>\n\t${valXml}`, re = new RegExp(`<key>${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<\\/key>\\s*(?:<string>[^<]*<\\/string>|<true\\/>|<false\\/>|<integer>[^<]*<\\/integer>|<real>[^<]*<\\/real>)`);
      plist = re.test(plist) ? plist.replace(re, entry.trim()) : plist.replace(/<\/dict>\s*<\/plist>/, `${entry}\n</dict>\n</plist>`);
    };
    for (const [k, v] of [['CFBundleIdentifier', app.id], ['CFBundleExecutable', exe], ['CFBundleName', app.displayName], ['CFBundleDisplayName', app.displayName], ['CFBundleShortVersionString', app.manifest.version ?? '1.0.0'], ['CFBundleVersion', process.env.EXACT_BUILD_NUMBER ?? '1'], ...(icon.CFBundleIconFile ? [['CFBundleIconFile', icon.CFBundleIconFile]] : [])]) setPlistKey(k, `<string>${esc(v)}</string>`);
    const grants = new Set([...(compat.reach?.grants ?? []), ...(compat.inputs?.grants ?? [])]), usage = { ...(compat.reach?.apple?.usage ?? compat.reach?.ios?.usage ?? {}) };
    for (const [grant, key, msg] of GRANT_USAGE) if (grants.has(grant) && !usage[key]) usage[key] = `${app.displayName} ${msg}`;
    for (const [k, v] of Object.entries(usage)) if (!plist.includes(`<key>${k}</key>`)) setPlistKey(k, `<string>${esc(v)}</string>`);
    for (const [k, v] of Object.entries(app.manifest?.host?.macos?.infoPlist ?? {})) {
      const valXml = typeof v === 'string' ? `<string>${esc(v)}</string>` : typeof v === 'boolean' ? (v ? '<true/>' : '<false/>') : typeof v === 'number' && Number.isFinite(v) ? (Number.isInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`) : null;
      if (valXml) setPlistKey(k, valXml);
    }
    writeFileSync(resolve(contents, 'Info.plist'), plist); timer.mark('resources');
    tool('codesign', ['--force', '--sign', '-', '--timestamp=none', bundle], { stdio: 'ignore' }); timer.mark('sign');
    rmSync(outZip, { force: true }); mkdirSync(dirname(outZip), { recursive: true });
    exec('zip', ['-q', '-1', '-r', '-y', outZip, bundleName], { cwd: work }); timer.mark('zip');
    if (trust === 'production') await writeReceipt({ app, platform: 'macos', target: TARGET, bakedDir: baked, artifactPath: outZip, env });
    console.log(`macos repack: ${outZip} (${timer.summary()})`);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
