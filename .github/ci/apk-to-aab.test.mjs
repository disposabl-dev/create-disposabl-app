import { test } from "node:test";
import assert from "node:assert/strict";
import { bundleConfigJson, classifyApkEntry } from "./apk-to-aab.mjs";

test("classifyApkEntry maps proto APK paths to valid AAB module layout and strips APK v1 signatures", () => {
  for (const [src, want] of [
    ["AndroidManifest.xml", "manifest/AndroidManifest.xml"], ["resources.pb", "resources.pb"],
    ["classes.dex", "dex/classes.dex"], ["classes2.dex", "dex/classes2.dex"],
    ["res/mipmap-xxxhdpi/exact_icon.png", "res/mipmap-xxxhdpi/exact_icon.png"], ["assets/app/index.js", "assets/app/index.js"],
    ["lib/arm64-v8a/libexactcanvas.so", "lib/arm64-v8a/libexactcanvas.so"],
    ["META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler", "root/META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler"],
    ["kotlin/kotlin.kotlin_builtins", "root/kotlin/kotlin.kotlin_builtins"],
    ["META-INF/MANIFEST.MF", null], ["META-INF/CERT.SF", null], ["META-INF/CERT.RSA", null], ["META-INF/ANDROID.EC", null], ["stamp-cert-sha256", null],
  ]) assert.equal(classifyApkEntry(src), want, src);
});

test("bundleConfigJson enables uncompressed native libs and ABI/density/language splits", () => {
  const { optimizations: o } = JSON.parse(bundleConfigJson());
  assert.equal(o.uncompressNativeLibraries.enabled, true);
  assert.equal(o.uncompressDexFiles.enabled, true);
  assert.deepEqual(o.splitsConfig.splitDimension.map(d => d.value), ["ABI", "SCREEN_DENSITY", "LANGUAGE"]);
});
