import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  findFunctionBodyStart,
  injectFunctionGuard,
  patchExactSdk,
  validateJavaScriptSyntax,
} from './patch-exact-sdk.mjs';

function makeFixtureSdk(files) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-exact-sdk-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

const VALID_REPACK_FIXTURE = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
export const withoutApp = ({ app: _app, icons: _icons, grantCeiling: _c, rustGrants: _r, javascriptGrants: _j, ...inputs }) => inputs;
export function diffInputs(differs, baseCompat, compat, canonical) {
  const fields = differs.includes('inputs') ? Object.keys(withoutApp({ ...baseCompat.inputs, ...compat.inputs })).filter(key => canonical(baseCompat.inputs?.[key] ?? null) !== canonical(compat.inputs?.[key] ?? null)).map(key => \`inputs.\${key}\`) : [];
  return fields;
}
export async function fakeRepack({ app, baseId, baseCompat, compat, baseReceipt, extras, graph, sdk, ipa, bundle, ent, build, whole, TARGET, refuse, withHostDeployment, developmentBuildEnv, compiledTargets, HOST_MACOS, receipt, shippedReceipt, baked }) {
  let env = withHostDeployment({ ...process.env, ...developmentBuildEnv(), EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, IPHONEOS_DEPLOYMENT_TARGET: compiledTargets(app, 'development').ios, EXACT_APPLE_LINK: 'all' });
  if (env.EXACT_UPDATE_TRUST && env.EXACT_UPDATE_TRUST !== 'development') refuse('only a development archive repacks');
  try {
    if (baseReceipt.build.nativeExtras !== extras) refuse('the app\\'s Swift module inputs changed (a package use or import, data words, or the theme of an app with Swift)');
    const a = { ...app, id: app.id, widgetTV: false, widgetHost: false };
    const b = { ...app, id: app.id, widgetTV: false, widgetHost: false };
    const c = { ...app, id: baseId };
    const written = receipt(app, { compatibilityId: compat.id, build });
    writeFileSync(resolve(bundle, 'receipt.json'), whole ? written : shippedReceipt(written));
    console.log(\`host/apple: \${ipa}\`);
    return Object.assign({ a, b, c }, { trust: 'development' });
  } finally {}
}
`;

const VALID_APP_SHELLS_FIXTURE = `
// Regression fixture matching Exact 908a09ad3b destructured option default in settleLock.
// export function settleLock(fake) { /* commented out declaration must be ignored */ }
export function settleLockHelper() { return 1; }
export function settleLock(dir, workspace, captured = dir + '/Cargo.lock', { metadata = true } = {}) {
  return { dir, workspace, captured, metadata };
}
`;

const VALID_VERIFY_HEADS_FIXTURE = `
function exactBake() {
  return 'default-bake';
}
export { exactBake };
`;

const VALID_NATIVE_EXTRAS_FIXTURE = `
const experimental = () => true;
export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>
  !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));
`;

const VALID_LINK_FIXTURE = `
export function linksByPlan(production, args = [], { force = false } = {}) {
  return production || force || args.includes('--link');
}
`;

test('injectFunctionGuard skips regex literals, destructured defaults, comments, and ignores env var mentions in comments', () => {
  const src = `
const earlierQuoteRegex = /['"]/;
const earlierSlashRegex = /\\/\\//;
// export function settleLock(ignored) { return 0; }
/* function settleLock(alsoIgnored) { return 0; } */
function settleLockHelper() { return 0; }
export function settleLock(
  dir,
  workspace,
  pattern = /\\)/,
  captured = \`\${dir}/{"brace"}\`, // comment with ) and {
  /* block comment ) { */
  { metadata = true, nested: { label = "){" } = {} } = {},
) {
  // Note: EXACT_REPACK_NO_RUST comment must NOT suppress guard injection!
  return { dir, workspace, pattern, captured, metadata, label };
}
`;
  const guard = "if (process.env.EXACT_REPACK_NO_RUST === '1') return;";
  const first = injectFunctionGuard(src, 'settleLock', guard);
  assert.equal(first.found, true);
  assert.equal(first.changed, true);
  assert.doesNotThrow(() => validateJavaScriptSyntax(first.source, 'app-shells.mjs'));
  assert.match(first.source, /\)\s*\{\n  if \(process\.env\.EXACT_REPACK_NO_RUST === '1'\) return;/);

  // Must not corrupt the destructured parameter list or regex default.
  assert.match(first.source, /pattern = \/\\\)\/,/);
  assert.match(first.source, /\{ metadata = true, nested: \{ label = "\)\{" \} = \{\} \} = \{\},/);

  // Must be idempotent on repeated invocations.
  const second = injectFunctionGuard(first.source, 'settleLock', guard);
  assert.equal(second.found, true);
  assert.equal(second.changed, false);
  assert.equal(second.alreadyApplied, true);
  assert.equal(second.source, first.source);
});

test('fastReceipt wraps upstream receipt fallback verbatim without losing new upstream arguments', () => {
  const upstreamRepack = VALID_REPACK_FIXTURE.replace(
    "const written = receipt(app, { compatibilityId: compat.id, build });\n    writeFileSync(resolve(bundle, 'receipt.json'), whole ? written : shippedReceipt(written));",
    "const written = receipt(app, { destination: made.destination, compatibilityId: compat.id, build });\n    writeFileSync(resolve(bundle, 'receipt.json'), whole ? written : shippedReceipt(written, app.dir, identityKind));",
  );
  const sdkDir = makeFixtureSdk({
    'scripts/app-shells.mjs': VALID_APP_SHELLS_FIXTURE,
    'scripts/verify-heads.mjs': VALID_VERIFY_HEADS_FIXTURE,
    'host/apple/repack.mjs': upstreamRepack,
  });
  try {
    patchExactSdk(sdkDir, { strict: true });
    const patched = readFileSync(join(sdkDir, 'host/apple/repack.mjs'), 'utf8');
    assert.match(patched, /destination: made\.destination/);
    assert.match(patched, /shippedReceipt\(written, app\.dir, identityKind\)/);
  } finally {
    rmSync(sdkDir, { recursive: true, force: true });
  }
});

test('validateJavaScriptSyntax catches broken destructured parameter injection', () => {
  const broken = "export function settleLock(dir, { if (process.env.EXACT_REPACK_NO_RUST === '1') return; metadata = true } = {}) { return dir; }";
  assert.throws(() => validateJavaScriptSyntax(broken, 'app-shells.mjs'), /JS syntax check failed/);
});

test('patchExactSdk applies all kit patches cleanly, is idempotent, and passes strict + smoke-import', () => {
  const sdkDir = makeFixtureSdk({
    'scripts/app-shells.mjs': VALID_APP_SHELLS_FIXTURE,
    'scripts/verify-heads.mjs': VALID_VERIFY_HEADS_FIXTURE,
    'host/apple/repack.mjs': VALID_REPACK_FIXTURE,
    'host/web-js/pointer.js': 'export function p(ev, s, enabled) { if (!ev.isPrimary || s.held !== null || !enabled()) return; }\n',
    'host/web/input-glue.js': 'export function g(e, held, el, disabled) { if (!e.isPrimary || held !== null || !el.isConnected || disabled()) return; }\n',
  });
  try {
    const extPath = join(sdkDir, '../ios-base-extensions.json');
    const first = patchExactSdk(sdkDir, {
      iosBaseExtensions: extPath,
      strict: true,
      smokeImport: true,
    });
    assert.ok(first.filter((r) => r.required).every((r) => r.applied));
    assert.ok(first.some((r) => r.changed));

    const shellsAfter = readFileSync(join(sdkDir, 'scripts/app-shells.mjs'), 'utf8');
    assert.match(shellsAfter, /\{ metadata = true \} = \{\}\) \{\n  if \(process\.env\.EXACT_REPACK_NO_RUST === '1'\) return;/);

    // Second run must be a strict no-op (idempotent) and still pass smoke-import.
    const second = patchExactSdk(sdkDir, {
      iosBaseExtensions: extPath,
      strict: true,
      smokeImport: true,
    });
    assert.equal(second.filter((r) => r.changed).length, 0);
  } finally {
    rmSync(sdkDir, { recursive: true, force: true });
  }
});

test('patchExactSdk --strict fails loudly when upstream Exact drifts a required anchor', () => {
  const sdkDir = makeFixtureSdk({
    'scripts/app-shells.mjs': 'export function renamedLock() { return null; }\n',
    'scripts/verify-heads.mjs': VALID_VERIFY_HEADS_FIXTURE,
    'host/apple/repack.mjs': VALID_REPACK_FIXTURE,
  });
  try {
    assert.throws(
      () => patchExactSdk(sdkDir, { strict: true }),
      /Exact SDK patch anchor drift detected.*scripts\/app-shells\.mjs \(settleLock-no-rust\)/,
    );
  } finally {
    rmSync(sdkDir, { recursive: true, force: true });
  }
});

test('patchExactSdk --superbase patches native-extras.mjs and link.mjs idempotently and passes smoke-import', () => {
  const sdkDir = makeFixtureSdk({
    'host/apple/native-extras.mjs': VALID_NATIVE_EXTRAS_FIXTURE,
    'host/apple/link.mjs': VALID_LINK_FIXTURE,
  });
  try {
    const first = patchExactSdk(sdkDir, { mode: 'superbase', strict: true, smokeImport: true });
    assert.equal(first.filter((r) => r.changed).length, 2);

    const second = patchExactSdk(sdkDir, { mode: 'superbase', strict: true, smokeImport: true });
    assert.equal(second.filter((r) => r.changed).length, 0);
  } finally {
    rmSync(sdkDir, { recursive: true, force: true });
  }
});

test('findFunctionBodyStart returns null when function is absent or unclosed', () => {
  assert.equal(findFunctionBodyStart('const x = 1;', 'settleLock'), null);
  assert.equal(findFunctionBodyStart('export function settleLock(a, b', 'settleLock'), null);
});
