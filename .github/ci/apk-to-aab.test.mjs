import { test } from "node:test";
import assert from "node:assert/strict";
import { bundleConfigJson, classifyApkEntry } from "./apk-to-aab.mjs";

test("classifyApkEntry maps proto APK paths to valid AAB module layout and strips APK v1 signatures", () => {
  assert.equal(classifyApkEntry("AndroidManifest.xml"), "manifest/AndroidManifest.xml");
  assert.equal(classifyApkEntry("resources.pb"), "resources.pb");
  assert.equal(classifyApkEntry("classes.dex"), "dex/classes.dex");
  assert.equal(classifyApkEntry("classes2.dex"), "dex/classes2.dex");
  assert.equal(classifyApkEntry("res/mipmap-xxxhdpi/exact_icon.png"), "res/mipmap-xxxhdpi/exact_icon.png");
  assert.equal(classifyApkEntry("assets/app/index.js"), "assets/app/index.js");
  assert.equal(classifyApkEntry("lib/arm64-v8a/libexactcanvas.so"), "lib/arm64-v8a/libexactcanvas.so");
  assert.equal(classifyApkEntry("META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler"), "root/META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler");
  assert.equal(classifyApkEntry("kotlin/kotlin.kotlin_builtins"), "root/kotlin/kotlin.kotlin_builtins");

  assert.equal(classifyApkEntry("META-INF/MANIFEST.MF"), null);
  assert.equal(classifyApkEntry("META-INF/CERT.SF"), null);
  assert.equal(classifyApkEntry("META-INF/CERT.RSA"), null);
  assert.equal(classifyApkEntry("META-INF/ANDROID.EC"), null);
  assert.equal(classifyApkEntry("stamp-cert-sha256"), null);
});

test("bundleConfigJson enables uncompressed native libs and ABI/density/language splits", () => {
  const cfg = JSON.parse(bundleConfigJson());
  assert.equal(cfg.optimizations.uncompressNativeLibraries.enabled, true);
  assert.equal(cfg.optimizations.uncompressDexFiles.enabled, true);
  const dims = cfg.optimizations.splitsConfig.splitDimension.map(d => d.value);
  assert.deepEqual(dims, ["ABI", "SCREEN_DENSITY", "LANGUAGE"]);
});
