import { existsSync, readdirSync } from "node:fs";

const APP_MENU_DYLIB_RE = /^OneSwiftPackage_(?:.+_)?AppMenu\.dylib$/;

// One namespaces Swift packages inside npm packages (e.g. OneSwiftPackage__disposabl_kit_AppMenu.dylib)
// while keeping local packages unprefixed (OneSwiftPackage_AppMenu.dylib).
export function findAppMenuDylibs(frameworksDir) {
  if (!existsSync(frameworksDir)) return [];
  return readdirSync(frameworksDir)
    .filter((entry) => APP_MENU_DYLIB_RE.test(entry))
    .sort();
}
