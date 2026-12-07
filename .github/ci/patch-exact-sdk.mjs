#!/usr/bin/env node
// Safe, idempotent, syntax-verified Exact SDK patcher shared by r2-kit.sh and r2-publish.sh.
//
// Why this exists:
// Upstream Exact SDK signatures evolve (e.g. destructured option parameters like
// `export function settleLock(dir, workspace, captured = ..., { metadata = true } = {}) {`).
// Ad-hoc `index("{")` or unverified substring edits silently produce syntax-broken JS that
// breaks every preview and production deploy. This module:
//   1. Locates function bodies using a balanced JS lexer (skipping strings, templates,
//      comments, and nested parameter `{ ... }` destructuring).
//   2. Makes every patch idempotent.
//   3. Validates JS/ESM syntax before atomically writing any file (never leaves broken JS).
//   4. Supports `--strict --smoke-import` so r2-publish.sh qualifies new Exact revisions
//      BEFORE promoting `current/common.json` in R2.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const isIdentChar = (ch) => /[A-Za-z0-9_$]/.test(ch);
const REGEX_PREV_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await', 'in', 'of', 'instanceof', 'new', 'else', 'do',
]);
const REGEX_PREV_PUNCT = new Set(['(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '%', '<', '>']);

/**
 * Determine whether a `/` at index `slashIndex` can begin a JS regex literal based on
 * the immediately preceding non-whitespace token.
 */
function canStartRegex(source, slashIndex) {
  let k = slashIndex - 1;
  while (k >= 0 && /\s/.test(source[k])) k -= 1;
  if (k < 0) return true;
  const ch = source[k];
  if (REGEX_PREV_PUNCT.has(ch)) return true;
  if (isIdentChar(ch)) {
    let start = k;
    while (start > 0 && isIdentChar(source[start - 1])) start -= 1;
    return REGEX_PREV_KEYWORDS.has(source.slice(start, k + 1));
  }
  return false;
}

/**
 * Advance past a JS comment, string, template literal, or regex literal starting at index `i`.
 * Returns the index immediately after the token, or `-1` if `source[i]` does not start one.
 */
function skipCommentOrString(source, i) {
  const ch = source[i];
  const next = source[i + 1];
  if (ch === '/' && next === '/') {
    const nl = source.indexOf('\n', i + 2);
    return nl === -1 ? source.length : nl + 1;
  }
  if (ch === '/' && next === '*') {
    const end = source.indexOf('*/', i + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (ch === '/' && canStartRegex(source, i)) {
    let j = i + 1;
    let inClass = false;
    while (j < source.length) {
      const c = source[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '\n' || c === '\r') return -1;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        j += 1;
        while (j < source.length && /[a-z]/i.test(source[j])) j += 1;
        return j;
      }
      j += 1;
    }
    return -1;
  }
  if (ch === '\'' || ch === '"') {
    let j = i + 1;
    while (j < source.length) {
      if (source[j] === '\\') { j += 2; continue; }
      if (source[j] === ch) return j + 1;
      j += 1;
    }
    return source.length;
  }
  if (ch === '`') {
    let j = i + 1;
    while (j < source.length) {
      if (source[j] === '\\') { j += 2; continue; }
      if (source[j] === '`') return j + 1;
      if (source[j] === '$' && source[j + 1] === '{') {
        j += 2;
        let depth = 1;
        while (j < source.length && depth > 0) {
          const skipped = skipCommentOrString(source, j);
          if (skipped !== -1) { j = skipped; continue; }
          if (source[j] === '{') depth += 1;
          else if (source[j] === '}') depth -= 1;
          j += 1;
        }
        continue;
      }
      j += 1;
    }
    return source.length;
  }
  return -1;
}

function skipWsAndComments(source, i) {
  let j = i;
  while (j < source.length) {
    if (/\s/.test(source[j])) { j += 1; continue; }
    if (source[j] === '/' && (source[j + 1] === '/' || source[j + 1] === '*')) {
      j = skipCommentOrString(source, j);
      continue;
    }
    break;
  }
  return j;
}

/**
 * Find the opening `{` of a top-level or nested `function <fnName>(...) {` declaration,
 * accurately skipping comments, strings, template literals, and nested `{ ... }` inside
 * parameter defaults/destructuring.
 */
export function findFunctionBodyStart(source, fnName) {
  let i = 0;
  while (i < source.length) {
    const skipped = skipCommentOrString(source, i);
    if (skipped !== -1) { i = skipped; continue; }
    if (
      source.startsWith('function', i) &&
      (i === 0 || !isIdentChar(source[i - 1])) &&
      (i + 8 >= source.length || !isIdentChar(source[i + 8]))
    ) {
      let j = skipWsAndComments(source, i + 8);
      if (source[j] === '*') j = skipWsAndComments(source, j + 1);
      if (
        source.startsWith(fnName, j) &&
        (j + fnName.length >= source.length || !isIdentChar(source[j + fnName.length]))
      ) {
        const paramsOpen = skipWsAndComments(source, j + fnName.length);
        if (source[paramsOpen] === '(') {
          let k = paramsOpen + 1;
          let depth = 1;
          while (k < source.length && depth > 0) {
            const innerSkipped = skipCommentOrString(source, k);
            if (innerSkipped !== -1) { k = innerSkipped; continue; }
            if (source[k] === '(') depth += 1;
            else if (source[k] === ')') depth -= 1;
            k += 1;
          }
          if (depth !== 0) return null;
          const paramsClose = k - 1;
          const bodyOpen = skipWsAndComments(source, k);
          if (source[bodyOpen] === '{') {
            return { headerStart: i, paramsOpen, paramsClose, bodyOpen };
          }
        }
      }
    }
    i += 1;
  }
  return null;
}

/**
 * Find the matching closing `}` for a block starting at `openBraceIndex`.
 */
function findMatchingBrace(source, openBraceIndex) {
  let j = openBraceIndex + 1;
  let depth = 1;
  while (j < source.length && depth > 0) {
    const skipped = skipCommentOrString(source, j);
    if (skipped !== -1) { j = skipped; continue; }
    if (source[j] === '{') depth += 1;
    else if (source[j] === '}') depth -= 1;
    j += 1;
  }
  return depth === 0 ? j - 1 : source.length;
}

/**
 * Return `source` with JS comments replaced by spaces so comment text cannot match code markers.
 */
function stripComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && (next === '/' || next === '*')) {
      const end = skipCommentOrString(source, i);
      out += ' ';
      i = end;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`' || (ch === '/' && canStartRegex(source, i))) {
      const end = skipCommentOrString(source, i);
      if (end !== -1) {
        out += source.slice(i, end);
        i = end;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Idempotently inject a guard statement at the start of `function <fnName>(...) {`.
 * Checks for the guard statement itself outside of comments so comments mentioning an env var
 * can never mask a missing guard.
 */
export function injectFunctionGuard(source, fnName, guardStmt) {
  const loc = findFunctionBodyStart(source, fnName);
  if (!loc) return { found: false, changed: false, alreadyApplied: false, source };
  const bodyEnd = findMatchingBrace(source, loc.bodyOpen);
  const bodyCode = stripComments(source.slice(loc.bodyOpen, bodyEnd));
  if (bodyCode.includes(guardStmt)) {
    return { found: true, changed: false, alreadyApplied: true, source };
  }
  const patched = `${source.slice(0, loc.bodyOpen + 1)}\n  ${guardStmt}${source.slice(loc.bodyOpen + 1)}`;
  return { found: true, changed: true, alreadyApplied: false, source: patched };
}

/**
 * Validate JavaScript/ESM syntax using Bun.Transpiler (under Bun) or `node --check` (under Node).
 * Throws an Error with details if the source is not syntactically valid JS/ESM.
 */
export function validateJavaScriptSyntax(source, label = 'module.mjs') {
  if (typeof globalThis.Bun !== 'undefined' && typeof globalThis.Bun.Transpiler === 'function') {
    try {
      const transpiler = new globalThis.Bun.Transpiler({ loader: 'js' });
      transpiler.transformSync(source);
      return;
    } catch (err) {
      throw new Error(`JS syntax check failed for ${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'exact-sdk-syntax-'));
  try {
    const file = join(dir, basename(label).endsWith('.mjs') ? basename(label) : `${basename(label)}.mjs`);
    writeFileSync(file, source, 'utf8');
    const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (res.status !== 0) {
      const detail = (res.stderr || res.stdout || `exit ${res.status}`).trim();
      throw new Error(`JS syntax check failed for ${label}: ${detail}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function replaceOnceIdempotent(source, oldText, newText, marker = newText) {
  if (source.includes(marker)) return { applied: true, changed: false, source };
  if (!source.includes(oldText)) return { applied: false, changed: false, source };
  return { applied: true, changed: true, source: source.replace(oldText, newText) };
}

function replaceAllIdempotent(source, oldText, newText, marker = newText) {
  if (!source.includes(oldText)) {
    return { applied: source.includes(marker), changed: false, source };
  }
  return { applied: true, changed: true, source: source.split(oldText).join(newText) };
}

function writeChecked(filePath, original, next, relLabel) {
  if (next === original) return false;
  validateJavaScriptSyntax(next, relLabel);
  const tmpPath = join(dirname(filePath), `.${basename(filePath)}.patch-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmpPath, next, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
  return true;
}

export function patchWebMultiTouch(sdkDir) {
  const results = [];
  const specs = [
    [
      'host/web-js/pointer.js',
      'if (!ev.isPrimary || s.held !== null || !enabled()) return;',
      'if ((!ev.isPrimary && ev.pointerType !== "touch") || s.held !== null || !enabled()) return;',
    ],
    [
      'host/web/input-glue.js',
      'if (!e.isPrimary || held !== null || !el.isConnected || disabled()) return;',
      'if ((!e.isPrimary && e.pointerType !== "touch") || held !== null || !el.isConnected || disabled()) return;',
    ],
  ];
  for (const [rel, oldText, newText] of specs) {
    const file = resolve(sdkDir, rel);
    if (!existsSync(file)) continue;
    const orig = readFileSync(file, 'utf8');
    const step = replaceOnceIdempotent(orig, oldText, newText);
    const wrote = writeChecked(file, orig, step.source, rel);
    results.push({ file: rel, patch: 'web-multitouch', required: false, applied: step.applied, changed: wrote });
  }
  return results;
}

export function patchAppShells(sdkDir) {
  const rel = 'scripts/app-shells.mjs';
  const file = resolve(sdkDir, rel);
  if (!existsSync(file)) return [{ file: rel, patch: 'settleLock-no-rust', required: true, applied: false, changed: false }];
  const orig = readFileSync(file, 'utf8');
  const guard = "if (process.env.EXACT_REPACK_NO_RUST === '1') return;";
  const step = injectFunctionGuard(orig, 'settleLock', guard);
  const wrote = writeChecked(file, orig, step.source, rel);
  return [{ file: rel, patch: 'settleLock-no-rust', required: true, applied: step.found, changed: wrote }];
}

export function patchVerifyHeads(sdkDir) {
  const rel = 'scripts/verify-heads.mjs';
  const file = resolve(sdkDir, rel);
  if (!existsSync(file)) return [{ file: rel, patch: 'exactBake-graph-tool', required: true, applied: false, changed: false }];
  const orig = readFileSync(file, 'utf8');
  const guard = 'if (process.env.EXACT_GRAPH_TOOL) return process.env.EXACT_GRAPH_TOOL;';
  const step = injectFunctionGuard(orig, 'exactBake', guard);
  const wrote = writeChecked(file, orig, step.source, rel);
  return [{ file: rel, patch: 'exactBake-graph-tool', required: true, applied: step.found, changed: wrote }];
}

export function patchAppleRepack(sdkDir, iosBaseExtensionsPath) {
  const rel = 'host/apple/repack.mjs';
  const file = resolve(sdkDir, rel);
  if (!existsSync(file)) return [{ file: rel, patch: 'repack-file', required: true, applied: false, changed: false }];
  const orig = readFileSync(file, 'utf8');
  let s = orig;
  const results = [];
  const extLiteral = JSON.stringify(iosBaseExtensionsPath);

  const runStep = (name, fn) => {
    const r = fn(s);
    s = r.source;
    results.push({ file: rel, patch: name, required: true, applied: r.applied, changed: r.changed });
  };

  runStep('withoutApp', (src) => replaceOnceIdempotent(
    src,
    'export const withoutApp = ({ app: _app, icons: _icons, grantCeiling: _c, rustGrants: _r, javascriptGrants: _j, ...inputs }) => inputs;',
    `export const withoutApp = ({ app: _app, icons: _icons, grantCeiling: _c, rustGrants: _r, javascriptGrants: _j, localizations: _loc, grantPurposes: _gp, keys: _k, typescriptModule: _tm, capabilities, ...inputs }) => {
  if (!capabilities || typeof capabilities !== 'object') return { ...inputs, ...(capabilities === undefined ? {} : { capabilities }) };
  // ExactAudioHost reads this preference from the Info.plist that repack regenerates.
  const { audioSession: _audioSession, ...nativeCapabilities } = capabilities;
  return { ...inputs, capabilities: nativeCapabilities };
};`,
    'localizations: _loc',
  ));

  runStep('inputsDiff', (src) => replaceOnceIdempotent(
    src,
    "  const fields = differs.includes('inputs') ? Object.keys(withoutApp({ ...baseCompat.inputs, ...compat.inputs })).filter(key => canonical(baseCompat.inputs?.[key] ?? null) !== canonical(compat.inputs?.[key] ?? null)).map(key => `inputs.${key}`) : [];",
    `  const baseInputs = withoutApp(baseCompat.inputs ?? {}), nextInputs = withoutApp(compat.inputs ?? {});
  const fields = differs.includes('inputs') ? Object.keys({ ...baseInputs, ...nextInputs }).filter(key => canonical(baseInputs[key] ?? null) !== canonical(nextInputs[key] ?? null)).map(key => \`inputs.\${key}\`) : [];`,
    'const baseInputs = withoutApp(baseCompat.inputs ?? {})',
  ));

  runStep('productionTrustEnv', (src) => replaceOnceIdempotent(
    src,
    "  let env = withHostDeployment({ ...process.env, ...developmentBuildEnv(), EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, IPHONEOS_DEPLOYMENT_TARGET: compiledTargets(app, 'development').ios, EXACT_APPLE_LINK: 'all' });\n  if (env.EXACT_UPDATE_TRUST && env.EXACT_UPDATE_TRUST !== 'development') refuse('only a development archive repacks');",
    "  const _trust = process.env.EXACT_UPDATE_TRUST || 'development';\n  let env = withHostDeployment({ ...process.env, ...(_trust === 'production' ? {} : developmentBuildEnv()), EXACT_UPDATE_TRUST: _trust, EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, IPHONEOS_DEPLOYMENT_TARGET: compiledTargets(app, _trust).ios, EXACT_APPLE_LINK: 'all' });\n  if (env.EXACT_UPDATE_TRUST && env.EXACT_UPDATE_TRUST !== 'development' && process.env.EXACT_REPACK_ALLOW_PRODUCTION !== '1') refuse('only a development archive repacks');",
    'EXACT_REPACK_ALLOW_PRODUCTION',
  ));

  runStep('trustReturn', (src) => replaceAllIdempotent(
    src,
    "trust: 'development' });",
    "trust: env.EXACT_UPDATE_TRUST || 'development' });",
    "trust: env.EXACT_UPDATE_TRUST || 'development' });",
  ));

  runStep('repackReceiptHelper', (src) => replaceOnceIdempotent(
    src,
    '    console.log(`host/apple: ${ipa}',
    `    if (env.EXACT_UPDATE_TRUST === 'production' && process.env.EXACT_REPACK_RECEIPT_HELPER) {\n      const { writeRepackBuildReceipt } = await import(process.env.EXACT_REPACK_RECEIPT_HELPER);\n      await writeRepackBuildReceipt({ app, platform: 'ios', target: TARGET, bakedDir: baked, artifactPath: resolve(ipa), env });\n    }\n    console.log(\`host/apple: \${ipa}`,
    'EXACT_REPACK_RECEIPT_HELPER',
  ));

  runStep('universalSuperBaseExtras', (src) => replaceOnceIdempotent(
    src,
    "    if (baseReceipt.build.nativeExtras !== extras) refuse('the app\\'s Swift module inputs changed (a package use or import, data words, or the theme of an app with Swift)');",
    `    if (baseReceipt.build.nativeExtras !== extras) {
      const baseExts = existsSync(${extLiteral}) ? new Set(JSON.parse(readFileSync(${extLiteral}, 'utf8'))) : new Set();
      const mods = app.modulesFor('ios');
      const { appleImplementations } = await import('../../js/bake/src/typescript.mjs');
      const { nativePackageConfig } = await import('../../js/bake/src/package-config.mjs');
      const impls = appleImplementations(app.dir, 'ios', graph.extensions ?? {}, graph.contractSources ?? []);
      const customNativeConfig = (mods.tags?.length ?? 0) > 0 ||
        Object.keys(nativePackageConfig(app.manifest, 'ios', env, true)).length > 0 ||
        impls.some(impl => impl.swiftPackages || impl.objc?.length || impl.objcModule);
      // The stock StoreUpdate module has no app theme references. Require the SDK implementation
      // itself before allowing a different forma file alongside a composed Swift module.
      const stockStoreUpdate = new URL('../../packages/store-update/apple/StoreUpdate.swift', import.meta.url);
      const usesNativeTheme = impls.some(impl => impl.swiftPackageInterface !== '@exact/store-update' ||
        impl.sources.length !== 1 || !existsSync(stockStoreUpdate) ||
        !readFileSync(impl.sources[0]).equals(readFileSync(stockStoreUpdate)));
      const hasCustomSwift = (mods.apple?.length ?? 0) > 0 || (mods.frameworks?.length ?? 0) > 0 ||
        (usesNativeTheme && existsSync(resolve(app.dir, 'app.forma'))) || Boolean(app.manifest?.data?.length);
      const unknownExt = impls.find(x => !baseExts.has(x.extension))?.extension;
      if (hasCustomSwift || customNativeConfig || unknownExt || baseExts.size === 0) {
        refuse(unknownExt ? \`extension \${unknownExt} is not pre-compiled in the universal iOS base\` : 'the app\\'s custom Swift/forma/data inputs require a full build');
      }
    }`,
    'is not pre-compiled in the universal iOS base',
  ));

  // Avoid `{ ...app }` eagerly invoking the `app.rust` getter (which triggers rustup during zero-Rust repack).
  runStep('lazyAppSpread', (src) => replaceAllIdempotent(
    src,
    '{ ...app, id: app.id, widgetTV: false, widgetHost: false }',
    'Object.assign(Object.create(app), { id: app.id, widgetTV: false, widgetHost: false })',
    'Object.assign(Object.create(app), { id: app.id, widgetTV: false, widgetHost: false })',
  ));

  runStep('lazyBaseIdSpread', (src) => replaceAllIdempotent(
    src,
    '{ ...app, id: baseId }',
    'Object.assign(Object.create(app), { id: baseId })',
    'Object.assign(Object.create(app), { id: baseId })',
  ));

  runStep('fastReceipt', (src) => {
    if (src.includes("process.env.EXACT_REPACK_FAST_RECEIPT === '1'")) {
      return { applied: true, changed: false, source: src };
    }
    const re = /const written = receipt\([^\n]+\n\s*writeFileSync\(resolve\(bundle, 'receipt\.json'\),[^\n]+;/;
    if (!re.test(src)) return { applied: false, changed: false, source: src };
    // Wrap the matched upstream receipt statements verbatim so the non-fast fallback always preserves upstream arguments.
    return {
      applied: true,
      changed: true,
      source: src.replace(
        re,
        (matched) => `if (process.env.EXACT_REPACK_FAST_RECEIPT === '1') { writeFileSync(resolve(bundle, 'receipt.json'), JSON.stringify({ exact: 1, compatibilityId: compat.id, repackedFrom: baseCompat.id }) + '\\n'); } else { ${matched} }`,
      ),
    };
  });

  writeChecked(file, orig, s, rel);
  return results;
}

export function patchSuperBaseApple(sdkDir) {
  const results = [];
  const extrasRel = 'host/apple/native-extras.mjs';
  const extrasFile = resolve(sdkDir, extrasRel);
  if (existsSync(extrasFile)) {
    const orig = readFileSync(extrasFile, 'utf8');
    const step = replaceOnceIdempotent(
      orig,
      "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));",
      "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  env.EXACT_SUPERBASE_BUILD === '1' || !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));",
      "env.EXACT_SUPERBASE_BUILD === '1'",
    );
    const wrote = writeChecked(extrasFile, orig, step.source, extrasRel);
    results.push({ file: extrasRel, patch: 'superbase-repackBase', required: true, applied: step.applied, changed: wrote });
  } else {
    results.push({ file: extrasRel, patch: 'superbase-repackBase', required: true, applied: false, changed: false });
  }

  const linkRel = 'host/apple/link.mjs';
  const linkFile = resolve(sdkDir, linkRel);
  if (existsSync(linkFile)) {
    const orig = readFileSync(linkFile, 'utf8');
    const step = injectFunctionGuard(
      orig,
      'linksByPlan',
      "if (process.env.EXACT_SUPERBASE_BUILD === '1') return false;",
    );
    const wrote = writeChecked(linkFile, orig, step.source, linkRel);
    results.push({ file: linkRel, patch: 'superbase-linksByPlan', required: true, applied: step.found, changed: wrote });
  } else {
    results.push({ file: linkRel, patch: 'superbase-linksByPlan', required: true, applied: false, changed: false });
  }
  return results;
}

export function smokeImportModules(sdkDir, relPaths) {
  const runtime = process.execPath;
  for (const rel of relPaths) {
    const abs = resolve(sdkDir, rel);
    if (!existsSync(abs)) {
      throw new Error(`Smoke-import failed: missing ${rel}`);
    }
    const url = pathToFileURL(abs).href;
    const res = spawnSync(runtime, ['-e', `await import(${JSON.stringify(url)});`], {
      encoding: 'utf8',
      env: { ...process.env, EXACT_FEEDBACK: '0' },
    });
    if (res.status !== 0) {
      const detail = (res.stderr || res.stdout || `exit ${res.status}`).trim();
      throw new Error(`Smoke-import failed for ${rel}:\n${detail}`);
    }
  }
}

export function patchExactSdk(sdkDir, options = {}) {
  const {
    mode = 'kit',
    iosBaseExtensions = resolve(sdkDir, '../bases/ios-base-extensions.json'),
    includeVerifyHeads = true,
    strict = false,
    smokeImport = false,
  } = options;

  const results = [];
  if (mode === 'web-only') {
    results.push(...patchWebMultiTouch(sdkDir));
  } else if (mode === 'superbase') {
    results.push(...patchSuperBaseApple(sdkDir));
  } else {
    results.push(...patchWebMultiTouch(sdkDir));
    results.push(...patchAppleRepack(sdkDir, iosBaseExtensions));
    results.push(...patchAppShells(sdkDir));
    if (includeVerifyHeads) {
      results.push(...patchVerifyHeads(sdkDir));
    }
  }

  if (strict) {
    const failed = results.filter((r) => r.required && !r.applied);
    if (failed.length > 0) {
      const list = failed.map((r) => `${r.file} (${r.patch})`).join(', ');
      throw new Error(`Exact SDK patch anchor drift detected (--strict): ${list}`);
    }
  }

  if (smokeImport) {
    const modules = mode === 'superbase'
      ? ['host/apple/native-extras.mjs', 'host/apple/link.mjs']
      : ['scripts/app-shells.mjs', 'scripts/verify-heads.mjs', 'host/apple/repack.mjs'];
    smokeImportModules(sdkDir, modules);
  }

  return results;
}

function parseCliArgs(argv) {
  let sdkDir = '';
  const options = {
    mode: 'kit',
    iosBaseExtensions: '',
    includeVerifyHeads: true,
    strict: false,
    smokeImport: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--superbase') options.mode = 'superbase';
    else if (arg === '--web-only') options.mode = 'web-only';
    else if (arg === '--no-verify-heads') options.includeVerifyHeads = false;
    else if (arg === '--strict') options.strict = true;
    else if (arg === '--smoke-import') options.smokeImport = true;
    else if (arg === '--ios-base-extensions') { options.iosBaseExtensions = argv[++i] ?? ''; }
    else if (!arg.startsWith('-') && !sdkDir) sdkDir = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!sdkDir) {
    throw new Error('Usage: patch-exact-sdk.mjs <sdk-dir> [--ios-base-extensions <path>] [--superbase|--web-only] [--no-verify-heads] [--strict] [--smoke-import]');
  }
  const resolvedSdkDir = resolve(sdkDir);
  if (!options.iosBaseExtensions) delete options.iosBaseExtensions;
  return { sdkDir: resolvedSdkDir, options };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  try {
    const { sdkDir, options } = parseCliArgs(process.argv.slice(2));
    const results = patchExactSdk(sdkDir, options);
    const changed = results.filter((r) => r.changed).length;
    const missing = results.filter((r) => r.required && !r.applied);
    if (missing.length > 0) {
      console.error(`patch-exact-sdk warning: unmatched anchors: ${missing.map((r) => `${r.file}:${r.patch}`).join(', ')}`);
    }
    if (options.strict) {
      console.log(`patch-exact-sdk: qualified ${results.filter((r) => r.required).length} required patches (${changed} modified)${options.smokeImport ? ' + smoke-import OK' : ''}`);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
