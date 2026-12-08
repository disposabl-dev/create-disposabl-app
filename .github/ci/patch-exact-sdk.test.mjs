import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findFunctionBodyStart, injectFunctionGuard, patchExactSdk, validateJavaScriptSyntax } from './patch-exact-sdk.mjs';

function makeFixtureSdk(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-exact-sdk-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) { const abs = join(dir, rel); mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, content, 'utf8'); }
  return dir;
}

const VALID_REPACK_FIXTURE = `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
    const a = { ...app, id: app.id, widgetTV: false, widgetHost: false }, b = { ...app, id: app.id, widgetTV: false, widgetHost: false }, c = { ...app, id: baseId };
    const written = receipt(app, { compatibilityId: compat.id, build });
    writeFileSync(resolve(bundle, 'receipt.json'), whole ? written : shippedReceipt(written));
    console.log(\`host/apple: \${ipa}\`); return Object.assign({ a, b, c }, { trust: 'development' });
  } finally {}
}\n`;
const VALID_APP_SHELLS = `// export function settleLock(fake) { /* ignored */ }\nexport function settleLockHelper() { return 1; }\nexport function settleLock(dir, workspace, captured = dir + '/Cargo.lock', { metadata = true } = {}) { return { dir, workspace, captured, metadata }; }\n`;
const VALID_VERIFY_HEADS = `function exactBake() { return 'default-bake'; }\nexport { exactBake };\n`;
const VALID_NATIVE_EXTRAS = `const experimental = () => true;\nexport const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));\n`;
const VALID_LINK = `export function linksByPlan(production, args = [], { force = false } = {}) { return production || force || args.includes('--link'); }\n`;

test('injectFunctionGuard skips regex literals, destructured defaults, comments, and ignores env var mentions in comments', () => {
  const src = `const earlierQuoteRegex = /['"]/, earlierSlashRegex = /\\/\\//;
// export function settleLock(ignored) { return 0; }
/* function settleLock(alsoIgnored) { return 0; } */
function settleLockHelper() { return 0; }
export function settleLock(dir, workspace, pattern = /\\)/, captured = \`\${dir}/{"brace"}\`, // comment with ) and {
  /* block comment ) { */ { metadata = true, nested: { label = "){" } = {} } = {}) {
  // Note: EXACT_REPACK_NO_RUST comment must NOT suppress guard injection!
  return { dir, workspace, pattern, captured, metadata, label };
}\n`;
  const guard = "if (process.env.EXACT_REPACK_NO_RUST === '1') return;", first = injectFunctionGuard(src, 'settleLock', guard);
  assert.deepEqual([first.found, first.changed], [true, true]);
  assert.doesNotThrow(() => validateJavaScriptSyntax(first.source, 'app-shells.mjs'));
  assert.match(first.source, /\)\s*\{\n  if \(process\.env\.EXACT_REPACK_NO_RUST === '1'\) return;/);
  assert.match(first.source, /pattern = \/\\\)\/,/);
  assert.match(first.source, /\{ metadata = true, nested: \{ label = "\)\{" \} = \{\} \} = \{\}\)/);
  const second = injectFunctionGuard(first.source, 'settleLock', guard);
  assert.deepEqual([second.found, second.changed, second.alreadyApplied, second.source === first.source], [true, false, true, true]);
});
test('fastReceipt wraps upstream receipt fallback verbatim without losing new upstream arguments', t => {
  const upstreamRepack = VALID_REPACK_FIXTURE.replace(
    "const written = receipt(app, { compatibilityId: compat.id, build });\n    writeFileSync(resolve(bundle, 'receipt.json'), whole ? written : shippedReceipt(written));",
    "const written = receipt(app, { destination: made.destination, compatibilityId: compat.id, build });\n    writeFileSync(resolve(bundle, 'receipt.json'), whole ? written : shippedReceipt(written, app.dir, identityKind));",
  );
  const sdkDir = makeFixtureSdk(t, { 'scripts/app-shells.mjs': VALID_APP_SHELLS, 'scripts/verify-heads.mjs': VALID_VERIFY_HEADS, 'host/apple/repack.mjs': upstreamRepack });
  patchExactSdk(sdkDir, { strict: true });
  const patched = readFileSync(join(sdkDir, 'host/apple/repack.mjs'), 'utf8');
  assert.match(patched, /destination: made\.destination/); assert.match(patched, /shippedReceipt\(written, app\.dir, identityKind\)/);
});
test('validateJavaScriptSyntax catches broken destructured parameter injection', () => {
  assert.throws(() => validateJavaScriptSyntax("export function settleLock(dir, { if (process.env.EXACT_REPACK_NO_RUST === '1') return; metadata = true } = {}) { return dir; }", 'app-shells.mjs'), /JS syntax check failed/);
});
test('patchExactSdk applies all kit patches cleanly, is idempotent, and passes strict + smoke-import', t => {
  const sdkDir = makeFixtureSdk(t, { 'scripts/app-shells.mjs': VALID_APP_SHELLS, 'scripts/verify-heads.mjs': VALID_VERIFY_HEADS, 'host/apple/repack.mjs': VALID_REPACK_FIXTURE });
  const opts = { iosBaseExtensions: join(sdkDir, '../ios-base-extensions.json'), strict: true, smokeImport: true }, first = patchExactSdk(sdkDir, opts);
  assert.ok(first.filter(r => r.required).every(r => r.applied) && first.some(r => r.changed));
  assert.match(readFileSync(join(sdkDir, 'scripts/app-shells.mjs'), 'utf8'), /\{ metadata = true \} = \{\}\) \{\n  if \(process\.env\.EXACT_REPACK_NO_RUST === '1'\) return;/);
  assert.equal(patchExactSdk(sdkDir, opts).filter(r => r.changed).length, 0);
});
test('patchExactSdk --strict fails loudly when upstream Exact drifts a required anchor', t => {
  const sdkDir = makeFixtureSdk(t, { 'scripts/app-shells.mjs': 'export function renamedLock() { return null; }\n', 'scripts/verify-heads.mjs': VALID_VERIFY_HEADS, 'host/apple/repack.mjs': VALID_REPACK_FIXTURE });
  assert.throws(() => patchExactSdk(sdkDir, { strict: true }), /Exact SDK patch anchor drift detected.*scripts\/app-shells\.mjs \(settleLock-no-rust\)/);
});
test('patchExactSdk --superbase patches native-extras.mjs and link.mjs idempotently and passes smoke-import', t => {
  const sdkDir = makeFixtureSdk(t, { 'host/apple/native-extras.mjs': VALID_NATIVE_EXTRAS, 'host/apple/link.mjs': VALID_LINK });
  const opts = { mode: 'superbase', strict: true, smokeImport: true };
  assert.equal(patchExactSdk(sdkDir, opts).filter(r => r.changed).length, 2);
  assert.equal(patchExactSdk(sdkDir, opts).filter(r => r.changed).length, 0);
});
test('findFunctionBodyStart returns null when function is absent or unclosed', () => {
  assert.equal(findFunctionBodyStart('const x = 1;', 'settleLock'), null);
  assert.equal(findFunctionBodyStart('export function settleLock(a, b', 'settleLock'), null);
});
