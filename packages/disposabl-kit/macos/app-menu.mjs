import { existsSync, readdirSync } from "node:fs";

const APP_MENU_DYLIB_RE = /^OneSwiftPackage_(?:.+_)?AppMenu\.dylib$/;

export const findAppMenuDylibs = (frameworksDir) =>
  existsSync(frameworksDir)
    ? readdirSync(frameworksDir)
        .filter((e) => APP_MENU_DYLIB_RE.test(e))
        .sort()
    : [];
