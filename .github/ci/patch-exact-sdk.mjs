#!/usr/bin/env node
// Safe, idempotent, syntax-verified Exact SDK patcher shared by r2-kit.sh and r2-publish.sh.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ID = /[A-Za-z0-9_$]/;
const RE_KW = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await', 'in', 'of', 'instanceof', 'new', 'else', 'do']);
const RE_PUNCT = new Set([...'([{,;:=!?&|^~+-*%<>']);

function canStartRegex(s, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(s[k])) k--;
  if (k < 0 || RE_PUNCT.has(s[k])) return true;
  if (!ID.test(s[k])) return false;
  let a = k;
  while (a > 0 && ID.test(s[a - 1])) a--;
  return RE_KW.has(s.slice(a, k + 1));
}

function skipToken(s, i) {
  const c = s[i], n = s[i + 1];
  if (c === '/' && (n === '/' || n === '*')) { const e = s.indexOf(n === '/' ? '\n' : '*/', i + 2); return e < 0 ? s.length : e + (n === '/' ? 1 : 2); }
  if (c === '/' && canStartRegex(s, i)) {
    for (let j = i + 1, cls = false; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '\n' || s[j] === '\r') return -1;
      if (s[j] === '[') cls = true; else if (s[j] === ']') cls = false;
      else if (s[j] === '/' && !cls) { while (++j < s.length && /[a-z]/i.test(s[j])); return j; }
    }
    return -1;
  }
  if (c === "'" || c === '"' || c === '`') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === c) return j + 1;
      else if (c === '`' && s[j] === '$' && s[j + 1] === '{') { const e = matchDelim(s, j + 1, '{', '}'); if (e < 0) return s.length; j = e; }
    }
    return s.length;
  }
  return -1;
}

function skipWs(s, i) {
  while (i < s.length) {
    if (/\s/.test(s[i])) i++;
    else if (s[i] === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) i = skipToken(s, i);
    else break;
  }
  return i;
}

function matchDelim(s, openIdx, open, close) {
  for (let j = openIdx + 1, depth = 1; j < s.length; ) {
    const sk = skipToken(s, j);
    if (sk !== -1) { j = sk; continue; }
    if (s[j] === open) depth++; else if (s[j] === close && !--depth) return j;
    j++;
  }
  return -1;
}

function stripComments(s) {
  let out = '';
  for (let i = 0; i < s.length; ) {
    const sk = skipToken(s, i);
    if (sk !== -1) { out += (s[i] === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) ? ' ' : s.slice(i, sk); i = sk; }
    else out += s[i++];
  }
  return out;
}

export function findFunctionBodyStart(source, fnName) {
  for (let i = 0; i < source.length; ) {
    const sk = skipToken(source, i);
    if (sk !== -1) { i = sk; continue; }
    if (source.startsWith('function', i) && !ID.test(source[i - 1] ?? '') && !ID.test(source[i + 8] ?? '')) {
      let j = skipWs(source, i + 8);
      if (source[j] === '*') j = skipWs(source, j + 1);
      if (source.startsWith(fnName, j) && !ID.test(source[j + fnName.length] ?? '')) {
        const paramsOpen = skipWs(source, j + fnName.length);
        if (source[paramsOpen] === '(') {
          const paramsClose = matchDelim(source, paramsOpen, '(', ')');
          if (paramsClose < 0) return null;
          const bodyOpen = skipWs(source, paramsClose + 1);
          if (source[bodyOpen] === '{') return { headerStart: i, paramsOpen, paramsClose, bodyOpen };
        }
      }
    }
    i++;
  }
  return null;
}

export function injectFunctionGuard(source, fnName, guardStmt) {
  const loc = findFunctionBodyStart(source, fnName);
  if (!loc) return { found: false, changed: false, alreadyApplied: false, source };
  const end = matchDelim(source, loc.bodyOpen, '{', '}');
  if (stripComments(source.slice(loc.bodyOpen, end < 0 ? source.length : end)).includes(guardStmt)) return { found: true, changed: false, alreadyApplied: true, source };
  return { found: true, changed: true, alreadyApplied: false, source: `${source.slice(0, loc.bodyOpen + 1)}\n  ${guardStmt}${source.slice(loc.bodyOpen + 1)}` };
}

export function validateJavaScriptSyntax(source, label = 'module.mjs') {
  if (typeof globalThis.Bun?.Transpiler === 'function') {
    try { new globalThis.Bun.Transpiler({ loader: 'js' }).transformSync(source); return; }
    catch (err) { throw new Error(`JS syntax check failed for ${label}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  const dir = mkdtempSync(join(tmpdir(), 'exact-sdk-syntax-'));
  try {
    const file = join(dir, basename(label).endsWith('.mjs') ? basename(label) : `${basename(label)}.mjs`);
    writeFileSync(file, source, 'utf8');
    const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`JS syntax check failed for ${label}: ${(res.stderr || res.stdout || `exit ${res.status}`).trim()}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const replaceIdem = (src, oldText, newText, { all = false, marker = newText } = {}) => {
  if (!all && src.includes(marker)) return { applied: true, changed: false, source: src };
  if (!src.includes(oldText)) return { applied: all ? src.includes(marker) : false, changed: false, source: src };
  return { applied: true, changed: true, source: all ? src.split(oldText).join(newText) : src.replace(oldText, newText) };
};

function writeChecked(filePath, original, next, relLabel) {
  if (next === original) return false;
  validateJavaScriptSyntax(next, relLabel);
  const tmpPath = join(dirname(filePath), `.${basename(filePath)}.patch-${process.pid}-${Date.now()}.tmp`);
  try { writeFileSync(tmpPath, next, 'utf8'); renameSync(tmpPath, filePath); return true; }
  catch (err) { rmSync(tmpPath, { force: true }); throw err; }
}

function patchGuard(sdkDir, rel, patch, fnName, guard) {
  const file = resolve(sdkDir, rel);
  if (!existsSync(file)) return [{ file: rel, patch, required: true, applied: false, changed: false }];
  const orig = readFileSync(file, 'utf8'), step = injectFunctionGuard(orig, fnName, guard);
  return [{ file: rel, patch, required: true, applied: step.found, changed: writeChecked(file, orig, step.source, rel) }];
}

export const patchAppShells = (sdkDir) => patchGuard(sdkDir, 'scripts/app-shells.mjs', 'settleLock-no-rust', 'settleLock', "if (process.env.EXACT_REPACK_NO_RUST === '1') return;");
export const patchVerifyHeads = (sdkDir) => patchGuard(sdkDir, 'scripts/verify-heads.mjs', 'exactBake-graph-tool', 'exactBake', 'if (process.env.EXACT_GRAPH_TOOL) return process.env.EXACT_GRAPH_TOOL;');

export function patchAppleRepack(sdkDir, iosBaseExtensionsPath) {
  const rel = 'host/apple/repack.mjs', file = resolve(sdkDir, rel);
  if (!existsSync(file)) return [{ file: rel, patch: 'repack-file', required: true, applied: false, changed: false }];
  const orig = readFileSync(file, 'utf8'), extLit = JSON.stringify(iosBaseExtensionsPath);
  const steps = [
    ['withoutApp', (s) => replaceIdem(s, 'export const withoutApp = ({ app: _app, icons: _icons, grantCeiling: _c, rustGrants: _r, javascriptGrants: _j, ...inputs }) => inputs;',
      `export const withoutApp = ({ app: _app, icons: _icons, grantCeiling: _c, rustGrants: _r, javascriptGrants: _j, localizations: _loc, grantPurposes: _gp, keys: _k, typescriptModule: _tm, capabilities, ...inputs }) => {\n  if (!capabilities || typeof capabilities !== 'object') return { ...inputs, ...(capabilities === undefined ? {} : { capabilities }) };\n  const { audioSession: _audioSession, ...nativeCapabilities } = capabilities;\n  return { ...inputs, capabilities: nativeCapabilities };\n};`, { marker: 'localizations: _loc' })],
    ['inputsDiff', (s) => replaceIdem(s, "  const fields = differs.includes('inputs') ? Object.keys(withoutApp({ ...baseCompat.inputs, ...compat.inputs })).filter(key => canonical(baseCompat.inputs?.[key] ?? null) !== canonical(compat.inputs?.[key] ?? null)).map(key => `inputs.${key}`) : [];",
      "  const baseInputs = withoutApp(baseCompat.inputs ?? {}), nextInputs = withoutApp(compat.inputs ?? {});\n  const fields = differs.includes('inputs') ? Object.keys({ ...baseInputs, ...nextInputs }).filter(key => canonical(baseInputs[key] ?? null) !== canonical(nextInputs[key] ?? null)).map(key => `inputs.${key}`) : [];", { marker: 'const baseInputs = withoutApp(baseCompat.inputs ?? {})' })],
    ['productionTrustEnv', (s) => replaceIdem(s, "  let env = withHostDeployment({ ...process.env, ...developmentBuildEnv(), EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, IPHONEOS_DEPLOYMENT_TARGET: compiledTargets(app, 'development').ios, EXACT_APPLE_LINK: 'all' });\n  if (env.EXACT_UPDATE_TRUST && env.EXACT_UPDATE_TRUST !== 'development') refuse('only a development archive repacks');",
      "  const _trust = process.env.EXACT_UPDATE_TRUST || 'development';\n  let env = withHostDeployment({ ...process.env, ...(_trust === 'production' ? {} : developmentBuildEnv()), EXACT_UPDATE_TRUST: _trust, EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, IPHONEOS_DEPLOYMENT_TARGET: compiledTargets(app, _trust).ios, EXACT_APPLE_LINK: 'all' });\n  if (env.EXACT_UPDATE_TRUST && env.EXACT_UPDATE_TRUST !== 'development' && process.env.EXACT_REPACK_ALLOW_PRODUCTION !== '1') refuse('only a development archive repacks');", { marker: 'EXACT_REPACK_ALLOW_PRODUCTION' })],
    ['trustReturn', (s) => replaceIdem(s, "trust: 'development' });", "trust: env.EXACT_UPDATE_TRUST || 'development' });", { all: true })],
    ['repackReceiptHelper', (s) => replaceIdem(s, '    console.log(`host/apple: ${ipa}',
      "    if (env.EXACT_UPDATE_TRUST === 'production' && process.env.EXACT_REPACK_RECEIPT_HELPER) {\n      const { writeRepackBuildReceipt } = await import(process.env.EXACT_REPACK_RECEIPT_HELPER);\n      await writeRepackBuildReceipt({ app, platform: 'ios', target: TARGET, bakedDir: baked, artifactPath: resolve(ipa), env });\n    }\n    console.log(`host/apple: ${ipa}", { marker: 'EXACT_REPACK_RECEIPT_HELPER' })],
    ['universalSuperBaseExtras', (s) => replaceIdem(s, "    if (baseReceipt.build.nativeExtras !== extras) refuse('the app\\'s Swift module inputs changed (a package use or import, data words, or the theme of an app with Swift)');",
      `    if (baseReceipt.build.nativeExtras !== extras) {\n      const baseExts = existsSync(${extLit}) ? new Set(JSON.parse(readFileSync(${extLit}, 'utf8'))) : new Set();\n      const mods = app.modulesFor('ios');\n      const { appleImplementations } = await import('../../js/bake/src/typescript.mjs');\n      const { nativePackageConfig } = await import('../../js/bake/src/package-config.mjs');\n      const impls = appleImplementations(app.dir, 'ios', graph.extensions ?? {}, graph.contractSources ?? []);\n      const customNativeConfig = (mods.tags?.length ?? 0) > 0 || Object.keys(nativePackageConfig(app.manifest, 'ios', env, true)).length > 0 || impls.some(impl => impl.swiftPackages || impl.objc?.length || impl.objcModule);\n      const stockStoreUpdate = new URL('../../packages/store-update/apple/StoreUpdate.swift', import.meta.url);\n      const usesNativeTheme = impls.some(impl => impl.swiftPackageInterface !== '@exact/store-update' || impl.sources.length !== 1 || !existsSync(stockStoreUpdate) || !readFileSync(impl.sources[0]).equals(readFileSync(stockStoreUpdate)));\n      const hasCustomSwift = (mods.apple?.length ?? 0) > 0 || (mods.frameworks?.length ?? 0) > 0 || (usesNativeTheme && existsSync(resolve(app.dir, 'app.forma'))) || Boolean(app.manifest?.data?.length);\n      const unknownExt = impls.find(x => !baseExts.has(x.extension))?.extension;\n      if (hasCustomSwift || customNativeConfig || unknownExt || baseExts.size === 0) refuse(unknownExt ? \`extension \${unknownExt} is not pre-compiled in the universal iOS base\` : 'the app\\'s custom Swift/forma/data inputs require a full build');\n    }`, { marker: 'is not pre-compiled in the universal iOS base' })],
    ['lazyAppSpread', (s) => replaceIdem(s, '{ ...app, id: app.id, widgetTV: false, widgetHost: false }', 'Object.assign(Object.create(app), { id: app.id, widgetTV: false, widgetHost: false })', { all: true })],
    ['lazyBaseIdSpread', (s) => replaceIdem(s, '{ ...app, id: baseId }', 'Object.assign(Object.create(app), { id: baseId })', { all: true })],
    ['fastReceipt', (s) => {
      if (s.includes("process.env.EXACT_REPACK_FAST_RECEIPT === '1'")) return { applied: true, changed: false, source: s };
      const re = /const written = receipt\([^\n]+\n\s*writeFileSync\(resolve\(bundle, 'receipt\.json'\),[^\n]+;/;
      return re.test(s) ? { applied: true, changed: true, source: s.replace(re, (m) => `if (process.env.EXACT_REPACK_FAST_RECEIPT === '1') { writeFileSync(resolve(bundle, 'receipt.json'), JSON.stringify({ exact: 1, compatibilityId: compat.id, repackedFrom: baseCompat.id }) + '\\n'); } else { ${m} }`) } : { applied: false, changed: false, source: s };
    }],
  ];
  let s = orig;
  const results = steps.map(([patch, fn]) => { const r = fn(s); s = r.source; return { file: rel, patch, required: true, applied: r.applied, changed: r.changed }; });
  writeChecked(file, orig, s, rel);
  return results;
}

export function patchSuperBaseApple(sdkDir) {
  const rel = 'host/apple/native-extras.mjs', file = resolve(sdkDir, rel);
  let res = { file: rel, patch: 'superbase-repackBase', required: true, applied: false, changed: false };
  if (existsSync(file)) {
    const orig = readFileSync(file, 'utf8'), step = replaceIdem(orig,
      "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));",
      "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  env.EXACT_SUPERBASE_BUILD === '1' || !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));", { marker: "env.EXACT_SUPERBASE_BUILD === '1'" });
    res = { file: rel, patch: 'superbase-repackBase', required: true, applied: step.applied, changed: writeChecked(file, orig, step.source, rel) };
  }
  return [res, ...patchGuard(sdkDir, 'host/apple/link.mjs', 'superbase-linksByPlan', 'linksByPlan', "if (process.env.EXACT_SUPERBASE_BUILD === '1') return false;")];
}

export function smokeImportModules(sdkDir, relPaths) {
  for (const rel of relPaths) {
    const abs = resolve(sdkDir, rel);
    if (!existsSync(abs)) throw new Error(`Smoke-import failed: missing ${rel}`);
    const res = spawnSync(process.execPath, ['-e', `await import(${JSON.stringify(pathToFileURL(abs).href)});`], { encoding: 'utf8', env: { ...process.env, EXACT_FEEDBACK: '0' } });
    if (res.status !== 0) throw new Error(`Smoke-import failed for ${rel}:\n${(res.stderr || res.stdout || `exit ${res.status}`).trim()}`);
  }
}

export function patchExactSdk(sdkDir, { mode = 'kit', iosBaseExtensions = resolve(sdkDir, '../bases/ios-base-extensions.json'), includeVerifyHeads = true, strict = false, smokeImport = false } = {}) {
  const results = mode === 'superbase' ? patchSuperBaseApple(sdkDir)
    : [...patchAppleRepack(sdkDir, iosBaseExtensions), ...patchAppShells(sdkDir), ...(includeVerifyHeads ? patchVerifyHeads(sdkDir) : [])];
  const failed = strict ? results.filter((r) => r.required && !r.applied) : [];
  if (failed.length) throw new Error(`Exact SDK patch anchor drift detected (--strict): ${failed.map((r) => `${r.file} (${r.patch})`).join(', ')}`);
  if (smokeImport) smokeImportModules(sdkDir, mode === 'superbase' ? ['host/apple/native-extras.mjs', 'host/apple/link.mjs'] : ['scripts/app-shells.mjs', 'scripts/verify-heads.mjs', 'host/apple/repack.mjs']);
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    let sdkDir = '';
    const options = { mode: 'kit', includeVerifyHeads: true, strict: false, smokeImport: false };
    for (let i = 2; i < process.argv.length; i++) {
      const a = process.argv[i];
      if (a === '--superbase') options.mode = 'superbase';
      else if (a === '--no-verify-heads') options.includeVerifyHeads = false;
      else if (a === '--strict') options.strict = true;
      else if (a === '--smoke-import') options.smokeImport = true;
      else if (a === '--ios-base-extensions') options.iosBaseExtensions = process.argv[++i] ?? '';
      else if (!a.startsWith('-') && !sdkDir) sdkDir = a;
      else throw new Error(`Unknown argument: ${a}`);
    }
    if (!sdkDir) throw new Error('Usage: patch-exact-sdk.mjs <sdk-dir> [--ios-base-extensions <path>] [--superbase] [--no-verify-heads] [--strict] [--smoke-import]');
    if (!options.iosBaseExtensions) delete options.iosBaseExtensions;
    const results = patchExactSdk(resolve(sdkDir), options), missing = results.filter((r) => r.required && !r.applied);
    if (missing.length) console.error(`patch-exact-sdk warning: unmatched anchors: ${missing.map((r) => `${r.file}:${r.patch}`).join(', ')}`);
    if (options.strict) console.log(`patch-exact-sdk: qualified ${results.filter((r) => r.required).length} required patches (${results.filter((r) => r.changed).length} modified)${options.smokeImport ? ' + smoke-import OK' : ''}`);
  } catch (err) { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); }
}
