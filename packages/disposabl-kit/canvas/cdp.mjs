import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import { basename, join } from "node:path";

const IS_WIN = process.platform === "win32";
const HEADLESS_SHELL_NAME_RE = /headless[-_]?shell/i;
const FREEZE_STYLE_ID = "__disposabl_cdp_freeze__";
const FREEZE_CSS = `*,*::before,*::after{animation-duration:0.001ms!important;transition-duration:0.001ms!important;scroll-behavior:auto!important}`;

const KEY_DEFINITIONS = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Shift: { key: "Shift", code: "ShiftLeft", keyCode: 16, modBit: 8 },
  Control: { key: "Control", code: "ControlLeft", keyCode: 17, modBit: 2 },
  Alt: { key: "Alt", code: "AltLeft", keyCode: 18, modBit: 1 },
  Meta: { key: "Meta", code: "MetaLeft", keyCode: 91, modBit: 4 },
};

const MODIFIER_ALIASES = {
  alt: "Alt",
  option: "Alt",
  control: "Control",
  ctrl: "Control",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  shift: "Shift",
  controlormeta: process.platform === "darwin" ? "Meta" : "Control",
};

function parseKeyChord(rawKey) {
  const str = String(rawKey || "Enter");
  if (str === "+") return { modifiers: [], mainKey: "+" };
  const parts = [];
  let cur = "";
  for (let i = 0; i < str.length; i++) {
    if (str[i] === "+" && cur.length > 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += str[i];
    }
  }
  if (cur.length > 0) parts.push(cur);
  if (parts.length <= 1) return { modifiers: [], mainKey: str };

  const modifiers = [];
  const mainKey = parts.pop();
  for (const part of parts) {
    const canonical = MODIFIER_ALIASES[part.trim().toLowerCase()];
    if (canonical && !modifiers.includes(canonical)) {
      modifiers.push(canonical);
    }
  }
  return { modifiers, mainKey };
}

function resolveSingleKeyDef(keyStr, { hasNonShiftModifier = false, hasShift = false } = {}) {
  if (KEY_DEFINITIONS[keyStr]) {
    const def = KEY_DEFINITIONS[keyStr];
    return hasNonShiftModifier ? { ...def, text: undefined } : def;
  }
  const isSingle = keyStr.length === 1;
  const effectiveKey = isSingle && hasShift && /^[a-z]$/.test(keyStr) ? keyStr.toUpperCase() : keyStr;
  const upper = isSingle ? effectiveKey.toUpperCase() : effectiveKey;
  const code = isSingle
    ? /^[A-Z]$/.test(upper)
      ? `Key${upper}`
      : /^[0-9]$/.test(upper)
        ? `Digit${upper}`
        : effectiveKey
    : effectiveKey;
  const keyCode = isSingle ? upper.charCodeAt(0) : 0;
  return {
    key: effectiveKey,
    code,
    keyCode,
    text: isSingle && !hasNonShiftModifier ? effectiveKey : undefined,
    unmodifiedText: isSingle && !hasNonShiftModifier ? keyStr : undefined,
  };
}

function resolveMacEditingCommands(mainKey, mask) {
  if (process.platform !== "darwin") return null;
  const hasMeta = Boolean(mask & 4);
  const hasCtrlOrAlt = Boolean(mask & (1 | 2));
  const hasShift = Boolean(mask & 8);
  if (!hasMeta || hasCtrlOrAlt) return null;
  const lower = String(mainKey || "").toLowerCase();
  if (!hasShift) {
    if (lower === "a") return ["selectAll"];
    if (lower === "c") return ["copy"];
    if (lower === "x") return ["cut"];
    if (lower === "v") return ["paste"];
    if (lower === "z") return ["undo"];
  } else if (lower === "z") {
    return ["redo"];
  }
  return null;
}

function parseVersionSegments(name) {
  const cleaned = String(name || "").replace(/^chromium[-_]?(?:headless[-_]?shell)?[-_]?/i, "");
  const parts = cleaned.match(/\d+/g);
  return parts ? parts.map((n) => Number(n)) : [];
}

function compareDirVersionsDesc(a, b) {
  const sa = parseVersionSegments(a);
  const sb = parseVersionSegments(b);
  const len = Math.max(sa.length, sb.length);
  for (let i = 0; i < len; i++) {
    const va = sa[i] ?? 0;
    const vb = sb[i] ?? 0;
    if (va !== vb) return vb - va;
  }
  return b.localeCompare(a);
}

function headlessShellCandidatePaths(dir, platform, arch) {
  const exeNames =
    platform === "win32"
      ? ["chrome-headless-shell.exe", "headless_shell.exe"]
      : ["chrome-headless-shell", "headless_shell"];
  const subdirs =
    platform === "darwin"
      ? arch === "arm64"
        ? ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-mac", ""]
        : ["chrome-headless-shell-mac-x64", "chrome-headless-shell-mac-arm64", "chrome-mac", ""]
      : platform === "win32"
        ? ["chrome-headless-shell-win64", "chrome-headless-shell-win32", "chrome-win", ""]
        : ["chrome-headless-shell-linux64", "chrome-linux", ""];

  const candidates = [];
  for (const sub of subdirs) {
    for (const exe of exeNames) {
      candidates.push(sub ? join(dir, sub, exe) : join(dir, exe));
    }
  }
  return candidates;
}

function fullChromiumCacheCandidatePaths(dir, platform, arch) {
  if (platform === "darwin") {
    const subdirs =
      arch === "arm64"
        ? ["chrome-mac-arm64", "chrome-mac", "chrome-mac-x64"]
        : ["chrome-mac-x64", "chrome-mac", "chrome-mac-arm64"];
    const out = [];
    for (const sub of subdirs) {
      out.push(
        join(dir, sub, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        join(dir, sub, "Chromium.app", "Contents", "MacOS", "Chromium"),
      );
    }
    return out;
  }
  if (platform === "win32") {
    return [
      join(dir, "chrome-win", "chrome.exe"),
      join(dir, "chrome-win64", "chrome.exe"),
    ];
  }
  return [
    join(dir, "chrome-linux", "chrome"),
    join(dir, "chrome-linux64", "chrome"),
  ];
}

function scanCachedHeadlessShell(roots, prefixRe, platform, arch) {
  const seen = new Set();
  for (const root of roots) {
    if (!root || seen.has(root)) continue;
    seen.add(root);
    if (!existsSync(root)) continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && prefixRe.test(d.name))
        .map((d) => d.name)
        .sort(compareDirVersionsDesc);
    } catch {
      continue;
    }
    for (const dirName of entries) {
      const fullDir = join(root, dirName);
      for (const candidate of headlessShellCandidatePaths(fullDir, platform, arch)) {
        if (existsSync(candidate)) return candidate;
      }
      // Fallback: scan one level of subdirectories for unknown arch directory names
      try {
        for (const sub of readdirSync(fullDir, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const exe = platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";
          const fallback = join(fullDir, sub.name, exe);
          if (existsSync(fallback)) return fallback;
        }
      } catch {
        /* ignore unreadable subdir */
      }
    }
  }
  return null;
}

function scanCachedFullChromium(roots, platform, arch) {
  const seen = new Set();
  for (const root of roots) {
    if (!root || seen.has(root)) continue;
    seen.add(root);
    if (!existsSync(root)) continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^chromium-\d+/i.test(d.name))
        .map((d) => d.name)
        .sort(compareDirVersionsDesc);
    } catch {
      continue;
    }
    for (const dirName of entries) {
      const fullDir = join(root, dirName);
      for (const candidate of fullChromiumCacheCandidatePaths(fullDir, platform, arch)) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function systemBrowserCandidates(platform, env) {
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Arc.app/Contents/MacOS/Arc",
    ];
  }
  if (platform === "win32") {
    return [
      env.PROGRAMFILES && join(env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
      env["PROGRAMFILES(X86)"] &&
        join(env["PROGRAMFILES(X86)"], "Google/Chrome/Application/chrome.exe"),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
      env.PROGRAMFILES && join(env.PROGRAMFILES, "Microsoft/Edge/Application/msedge.exe"),
      env["PROGRAMFILES(X86)"] &&
        join(env["PROGRAMFILES(X86)"], "Microsoft/Edge/Application/msedge.exe"),
      env.PROGRAMFILES && join(env.PROGRAMFILES, "BraveSoftware/Brave-Browser/Application/brave.exe"),
    ].filter(Boolean);
  }
  return [
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
    "/usr/bin/brave-browser",
  ];
}

/**
 * Discovers the fastest available Chromium/Chrome executable.
 * When `headless === true`, prefers cached `chrome-headless-shell` first (sub-100ms launch),
 * then falls back to system Chrome/Chromium/Edge/Brave.
 * When `headless === false`, skips headless-shell and uses a headed browser binary.
 */
export function findChromiumBinary({
  headless = true,
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  homeDir = os.homedir(),
  systemCandidates = null,
} = {}) {
  const override = typeof env?.DISPOSABL_CHROME_BIN === "string" ? env.DISPOSABL_CHROME_BIN.trim() : "";
  if (override && existsSync(override)) {
    const isShell = HEADLESS_SHELL_NAME_RE.test(basename(override));
    if (headless || !isShell) {
      return { executablePath: override, isHeadlessShell: isShell, source: "env" };
    }
  }

  const e2eRoots = [
    env?.E2E_BROWSERS_PATH,
    join(homeDir, "Library", "Caches", "e2e", "browsers"),
    join(homeDir, ".cache", "e2e", "browsers"),
    env?.LOCALAPPDATA && join(env.LOCALAPPDATA, "e2e", "browsers"),
  ].filter(Boolean);

  const pwRoots = [
    env?.PLAYWRIGHT_BROWSERS_PATH,
    join(homeDir, "Library", "Caches", "ms-playwright"),
    join(homeDir, ".cache", "ms-playwright"),
    env?.LOCALAPPDATA && join(env.LOCALAPPDATA, "ms-playwright"),
  ].filter(Boolean);

  if (headless) {
    const e2eShell = scanCachedHeadlessShell(
      e2eRoots,
      /^chromium-headless-shell-/i,
      platform,
      arch,
    );
    if (e2eShell) {
      return { executablePath: e2eShell, isHeadlessShell: true, source: "e2e-headless-shell" };
    }
    const pwShell = scanCachedHeadlessShell(
      pwRoots,
      /^chromium_headless_shell-/i,
      platform,
      arch,
    );
    if (pwShell) {
      return { executablePath: pwShell, isHeadlessShell: true, source: "playwright-headless-shell" };
    }
  }

  const sysList = Array.isArray(systemCandidates)
    ? systemCandidates
    : systemBrowserCandidates(platform, env || {});
  const sysHit = sysList.find((p) => p && existsSync(p));
  if (sysHit) {
    return { executablePath: sysHit, isHeadlessShell: false, source: "system" };
  }

  // Last-resort fallback: full Chromium binary from e2e or ms-playwright cache
  const fullCached = scanCachedFullChromium([...e2eRoots, ...pwRoots], platform, arch);
  if (fullCached) {
    return { executablePath: fullCached, isHeadlessShell: false, source: "cached-chromium" };
  }

  return null;
}

function createTinyEmitter() {
  const map = new Map();
  return {
    on(event, fn) {
      let set = map.get(event);
      if (!set) {
        set = new Set();
        map.set(event, set);
      }
      set.add(fn);
      return this;
    },
    off(event, fn) {
      map.get(event)?.delete(fn);
      return this;
    },
    once(event, fn) {
      const wrapped = (...args) => {
        this.off(event, wrapped);
        fn(...args);
      };
      return this.on(event, wrapped);
    },
    emit(event, ...args) {
      const set = map.get(event);
      if (!set) return;
      for (const fn of [...set]) {
        try {
          fn(...args);
        } catch {
          /* isolate listener errors */
        }
      }
    },
    clear() {
      map.clear();
    },
  };
}

function killProcessGroup(child) {
  if (!child || !child.pid || child.exitCode !== null) return;
  if (IS_WIN) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }
  }, 1500);
  timer.unref?.();
}

function formatRemoteObject(arg) {
  if (!arg || typeof arg !== "object") return "";
  if ("value" in arg && arg.value !== undefined) {
    return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
  }
  if (typeof arg.description === "string") return arg.description;
  if (typeof arg.unserializableValue === "string") return arg.unserializableValue;
  return String(arg.type || "");
}

function normalizeCookieForCdp(c) {
  if (!c || typeof c !== "object" || !c.name) return null;
  const out = {
    name: String(c.name),
    value: String(c.value ?? ""),
  };
  if (typeof c.url === "string" && c.url) out.url = c.url;
  if (typeof c.domain === "string" && c.domain) out.domain = c.domain;
  if (typeof c.path === "string" && c.path) out.path = c.path;
  if (!out.url && !out.domain) return null;
  if (typeof c.secure === "boolean") out.secure = c.secure;
  if (typeof c.httpOnly === "boolean") out.httpOnly = c.httpOnly;
  if (c.sameSite === "Strict" || c.sameSite === "Lax" || c.sameSite === "None") {
    out.sameSite = c.sameSite;
  }
  if (typeof c.expires === "number" && Number.isFinite(c.expires) && c.expires > 0) {
    out.expires = c.expires;
  }
  return out;
}

function buildLocalStorageSeedScript(origins) {
  const map = {};
  for (const item of Array.isArray(origins) ? origins : []) {
    if (!item?.origin || !Array.isArray(item.localStorage) || item.localStorage.length === 0) {
      continue;
    }
    const entries = item.localStorage
      .filter((e) => e && typeof e.name === "string" && typeof e.value === "string")
      .map((e) => [e.name, e.value]);
    if (entries.length > 0) map[String(item.origin)] = entries;
  }
  if (Object.keys(map).length === 0) return null;
  return `(() => {
    try {
      const map = ${JSON.stringify(map)};
      const entries = map[window.location.origin];
      if (!entries || !entries.length) return;
      const flag = "__disposabl_cdp_ls_seeded__";
      if (window.sessionStorage.getItem(flag) === "1") return;
      for (const [k, v] of entries) window.localStorage.setItem(k, v);
      window.sessionStorage.setItem(flag, "1");
    } catch {}
  })();`;
}

/**
 * In-page locator resolver shared by all CdpLocator operations (`waitFor`, `click`, `hover`,
 * `fill`, `press`). Returns a live Element (or null) matching the locator descriptor.
 */
const LOCATOR_RESOLVER_FN = `function __resolveDisposablLocator(spec) {
  const norm = (s) => String(s || "").trim().replace(/\\s+/g, " ").toLowerCase();
  const isVisible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const isDisabled = (el) => {
    if (!el || !(el instanceof Element)) return true;
    if ("disabled" in el && Boolean(el.disabled)) return true;
    if (el.hasAttribute("disabled")) return true;
    if (String(el.getAttribute("aria-disabled") || "").toLowerCase() === "true") return true;
    if (el.closest('button[disabled], input[disabled], select[disabled], textarea[disabled], [aria-disabled="true"]')) {
      return true;
    }
    const formCtrl = el.closest("button, input, select, textarea");
    if (formCtrl) {
      for (
        let fieldset = formCtrl.closest("fieldset[disabled]");
        fieldset;
        fieldset = fieldset.parentElement?.closest("fieldset[disabled]") || null
      ) {
        const legend = fieldset.querySelector(":scope > legend");
        if (!legend || !legend.contains(formCtrl)) return true;
      }
    }
    return false;
  };
  const isEditable = (el) => {
    if (isDisabled(el)) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (el.readOnly || el.hasAttribute("readonly")) return false;
      if (String(el.getAttribute("aria-readonly") || "").toLowerCase() === "true") return false;
      return true;
    }
    if (el.isContentEditable) {
      if (String(el.getAttribute("aria-readonly") || "").toLowerCase() === "true") return false;
      return true;
    }
    return false;
  };
  const getAccessibleName = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const lb = el.getAttribute("aria-labelledby");
    if (lb) {
      const parts = lb.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || "").filter(Boolean);
      if (parts.length) return parts.join(" ");
    }
    if (el.id) {
      const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lbl) return lbl.innerText || lbl.textContent || "";
    }
    const wrapLabel = el.closest("label");
    if (wrapLabel && wrapLabel !== el) return wrapLabel.innerText || wrapLabel.textContent || "";
    return el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.innerText || el.textContent || "";
  };
  let matches = [];
  if (spec.kind === "selector") {
    matches = Array.from(document.querySelectorAll(spec.value));
  } else if (spec.kind === "role") {
    const role = String(spec.value || "").toLowerCase();
    const roleSelectors = {
      button: 'button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"]',
      link: 'a[href], [role="link"]',
      textbox: 'input:not([type]), input[type="text"], input[type="email"], input[type="password"], input[type="search"], input[type="url"], input[type="tel"], textarea, [role="textbox"]',
      checkbox: 'input[type="checkbox"], [role="checkbox"]',
      radio: 'input[type="radio"], [role="radio"]',
      combobox: 'select, [role="combobox"]',
      heading: 'h1, h2, h3, h4, h5, h6, [role="heading"]',
      tab: '[role="tab"]',
      tablist: '[role="tablist"]',
      dialog: 'dialog, [role="dialog"]',
      menuitem: '[role="menuitem"]',
      option: 'option, [role="option"]',
      img: 'img, [role="img"]',
      navigation: 'nav, [role="navigation"]',
      main: 'main, [role="main"]',
      list: 'ul, ol, [role="list"]',
      listitem: 'li, [role="listitem"]',
    };
    const sel = roleSelectors[role] || ('[role="' + CSS.escape(role) + '"]');
    matches = Array.from(document.querySelectorAll(sel));
    if (spec.name) {
      const want = norm(spec.name);
      matches = matches.filter((el) => norm(getAccessibleName(el)).includes(want));
    }
  } else if (spec.kind === "label") {
    const want = norm(spec.value);
    const out = [];
    for (const lbl of document.querySelectorAll("label")) {
      if (!norm(lbl.innerText || lbl.textContent).includes(want)) continue;
      if (lbl.htmlFor) {
        const target = document.getElementById(lbl.htmlFor);
        if (target) out.push(target);
      } else {
        const nested = lbl.querySelector("input, textarea, select, button");
        if (nested) out.push(nested);
      }
    }
    for (const el of document.querySelectorAll("[aria-label], [aria-labelledby]")) {
      if (norm(getAccessibleName(el)).includes(want) && !out.includes(el)) out.push(el);
    }
    matches = out;
  } else if (spec.kind === "placeholder") {
    const want = norm(spec.value);
    matches = Array.from(document.querySelectorAll("[placeholder]")).filter((el) =>
      norm(el.getAttribute("placeholder")).includes(want)
    );
  } else if (spec.kind === "text") {
    const want = norm(spec.value);
    const allVisible = Array.from(document.querySelectorAll("*")).filter((el) => {
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT") return false;
      if (!isVisible(el)) return false;
      const rawTxt = typeof el.innerText === "string" ? el.innerText : el.textContent;
      const txt = norm(rawTxt);
      return txt && txt.includes(want);
    });
    // Prefer deepest VISIBLE matching elements so hidden descendants never shadow a visible parent.
    matches = allVisible.filter((el) => !allVisible.some((other) => other !== el && el.contains(other)));
  }
  const visible = matches.filter(isVisible);
  const visibleTarget = visible[0] || null;
  return {
    total: matches.length,
    visibleCount: visible.length,
    target: visibleTarget || matches[0] || null,
    visibleTarget,
    targetDisabled: visibleTarget ? isDisabled(visibleTarget) : true,
    targetEditable: visibleTarget ? isEditable(visibleTarget) : false,
  };
}`;

export class CdpLocator {
  constructor(page, spec, { firstOnly = false } = {}) {
    this._page = page;
    this._spec = spec;
    this._firstOnly = firstOnly;
  }

  first() {
    return new CdpLocator(this._page, this._spec, { firstOnly: true });
  }

  _describe() {
    return `${this._spec.kind}(${JSON.stringify(this._spec.value)}${this._spec.name ? `, name=${JSON.stringify(this._spec.name)}` : ""})`;
  }

  async _pollState(state, timeout) {
    const deadline = Date.now() + Math.max(100, Number(timeout) || 6000);
    let lastRes = null;
    while (true) {
      const res = await this._page.evaluate(
        `(spec => { ${LOCATOR_RESOLVER_FN} const r = __resolveDisposablLocator(spec); return { total: r.total, visibleCount: r.visibleCount, targetDisabled: r.targetDisabled, targetEditable: r.targetEditable }; })(${JSON.stringify(this._spec)})`,
      );
      lastRes = res;
      const visibleCount = res?.visibleCount ?? 0;
      const isVis = visibleCount > 0;
      if ((state === "visible" || state === "enabled" || state === "editable") && isVis) {
        if (!this._firstOnly && visibleCount > 1) {
          throw new Error(
            `Strict mode violation: locator ${this._describe()} resolved to ${visibleCount} visible elements (pass first: true or narrow the locator).`,
          );
        }
        if (state === "visible") return true;
        if (state === "enabled" && !res.targetDisabled) return true;
        if (state === "editable" && res.targetEditable) return true;
      }
      if (state === "hidden" && !isVis) return true;
      if (Date.now() >= deadline) {
        if (state === "enabled" && (lastRes?.visibleCount ?? 0) > 0 && lastRes?.targetDisabled) {
          throw new Error(
            `Timed out waiting for locator ${this._describe()} to be enabled (element is disabled) (${timeout}ms).`,
          );
        }
        if (state === "editable" && (lastRes?.visibleCount ?? 0) > 0 && !lastRes?.targetEditable) {
          throw new Error(
            `Timed out waiting for locator ${this._describe()} to be editable (element is disabled or read-only) (${timeout}ms).`,
          );
        }
        throw new Error(
          `Timed out waiting for locator ${this._describe()} to be ${state} (${timeout}ms).`,
        );
      }
      await this._page.waitForTimeout(50);
    }
  }

  async waitFor({ state = "visible", timeout = 6000 } = {}) {
    await this._pollState(state, timeout);
  }

  async _scrollAndBox(timeout, { requireEnabled = false } = {}) {
    await this._pollState(requireEnabled ? "enabled" : "visible", timeout);
    const box = await this._page.evaluate(
      `((spec, reqEnabled) => {
        ${LOCATOR_RESOLVER_FN}
        const r = __resolveDisposablLocator(spec);
        const el = r.visibleTarget;
        if (!el) return null;
        if (reqEnabled && r.targetDisabled) return { blocked: "disabled" };
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height };
      })(${JSON.stringify(this._spec)}, ${JSON.stringify(requireEnabled)})`,
    );
    if (box?.blocked === "disabled") {
      throw new Error(`Locator ${this._describe()} became disabled before click.`);
    }
    if (!box || box.width <= 0 || box.height <= 0) {
      throw new Error(`Locator ${this._describe()} is not visible for pointer action.`);
    }
    return box;
  }

  async click({ timeout = 6000 } = {}) {
    const box = await this._scrollAndBox(timeout, { requireEnabled: true });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y,
    });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
  }

  async hover({ timeout = 6000 } = {}) {
    const box = await this._scrollAndBox(timeout, { requireEnabled: false });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y,
    });
  }

  async fill(value, { timeout = 6000 } = {}) {
    await this._pollState("editable", timeout);
    const text = String(value ?? "");
    const mode = await this._page.evaluate(
      `((spec, val) => {
        ${LOCATOR_RESOLVER_FN}
        const r = __resolveDisposablLocator(spec);
        const el = r.visibleTarget;
        if (!el) return "missing";
        if (!r.targetEditable) return "not-editable";
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        if (typeof el.focus === "function") el.focus();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const proto = el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, "value");
          if (desc && typeof desc.set === "function") desc.set.call(el, val);
          else el.value = val;
          el.dispatchEvent(new InputEvent("input", { bubbles: true, data: val, inputType: "insertText" }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return "done";
        }
        if (el.isContentEditable) {
          el.textContent = "";
          return "contenteditable";
        }
        return "unsupported";
      })(${JSON.stringify(this._spec)}, ${JSON.stringify(text)})`,
    );
    if (mode === "missing") {
      throw new Error(`Locator ${this._describe()} not found for fill().`);
    }
    if (mode === "not-editable") {
      throw new Error(`Locator ${this._describe()} is disabled or read-only for fill().`);
    }
    if (mode === "contenteditable") {
      await this._page._send("Input.insertText", { text });
      return;
    }
    if (mode !== "done") {
      throw new Error(`Locator ${this._describe()} is not an editable input element.`);
    }
  }

  async press(key, { timeout = 6000 } = {}) {
    await this._pollState("visible", timeout);
    await this._page.evaluate(
      `(spec => {
        ${LOCATOR_RESOLVER_FN}
        const r = __resolveDisposablLocator(spec);
        const el = r.visibleTarget;
        if (el && typeof el.focus === "function") el.focus();
      })(${JSON.stringify(this._spec)})`,
    );
    await this._page.keyboard.press(key);
  }
}

export class CdpPage {
  constructor(context, { targetId, sessionId, viewport, deviceScaleFactor = 1 }) {
    this._context = context;
    this._browser = context._browser;
    this._targetId = targetId;
    this._sessionId = sessionId;
    this._viewport = viewport || { width: 1440, height: 900 };
    this._dpr = deviceScaleFactor;
    this._url = "about:blank";
    this._closed = false;
    this._emitter = createTinyEmitter();
    this._wsByRequestId = new Map();
    this._inFlight = new Map();
    this._idleWaiters = new Set();
    this._loadWaiters = new Set();
    this._domContentWaiters = new Set();
    this._loadFired = false;
    this._domContentFired = false;
    this._mainFrameId = targetId || null;
    this._pendingLoaderId = null;
    this._lastNavStatus = null;

    this._unsubscribe = this._browser._registerSession(sessionId, (method, params) => {
      this._handleEvent(method, params);
    });

    this.keyboard = {
      press: async (rawKey) => {
        const { modifiers, mainKey } = parseKeyChord(rawKey);
        let mask = 0;
        const pressedMods = [];
        try {
          for (const modName of modifiers) {
            const modDef = KEY_DEFINITIONS[modName];
            if (!modDef) continue;
            mask |= modDef.modBit || 0;
            pressedMods.push(modDef);
            await this._send("Input.dispatchKeyEvent", {
              type: "rawKeyDown",
              key: modDef.key,
              code: modDef.code,
              windowsVirtualKeyCode: modDef.keyCode,
              nativeVirtualKeyCode: modDef.keyCode,
              modifiers: mask,
            });
          }
          const hasNonShiftMod = Boolean(mask & (1 | 2 | 4));
          const hasShift = Boolean(mask & 8);
          const def = resolveSingleKeyDef(mainKey, { hasNonShiftModifier: hasNonShiftMod, hasShift });
          const commands = resolveMacEditingCommands(mainKey, mask);
          await this._send("Input.dispatchKeyEvent", {
            type: def.text ? "keyDown" : "rawKeyDown",
            key: def.key,
            code: def.code,
            windowsVirtualKeyCode: def.keyCode,
            nativeVirtualKeyCode: def.keyCode,
            modifiers: mask,
            ...(def.text ? { text: def.text, unmodifiedText: def.unmodifiedText ?? def.text } : {}),
            ...(commands ? { commands } : {}),
          });
          await this._send("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: def.key,
            code: def.code,
            windowsVirtualKeyCode: def.keyCode,
            nativeVirtualKeyCode: def.keyCode,
            modifiers: mask,
          });
        } finally {
          for (let i = pressedMods.length - 1; i >= 0; i--) {
            const modDef = pressedMods[i];
            mask &= ~(modDef.modBit || 0);
            await this._send("Input.dispatchKeyEvent", {
              type: "keyUp",
              key: modDef.key,
              code: modDef.code,
              windowsVirtualKeyCode: modDef.keyCode,
              nativeVirtualKeyCode: modDef.keyCode,
              modifiers: mask,
            }).catch(() => {});
          }
        }
      },
    };
  }

  _send(method, params = {}, timeoutMs = 30_000) {
    if (this._closed) return Promise.reject(new Error("CDP page is closed."));
    return this._browser.send(method, params, this._sessionId, timeoutMs);
  }

  on(event, fn) {
    this._emitter.on(event, fn);
    return this;
  }

  off(event, fn) {
    this._emitter.off(event, fn);
    return this;
  }

  once(event, fn) {
    this._emitter.once(event, fn);
    return this;
  }

  url() {
    return this._url;
  }

  _notifyIdleWaiters() {
    for (const waiter of this._idleWaiters) {
      waiter.check();
    }
  }

  _handleEvent(method, params = {}) {
    if (method === "Page.frameNavigated") {
      const frame = params.frame;
      if (frame && !frame.parentId) {
        this._mainFrameId = frame.id;
        if (typeof frame.url === "string") this._url = frame.url;
      }
      return;
    }
    if (method === "Page.navigatedWithinDocument") {
      if (!this._mainFrameId || params.frameId === this._mainFrameId) {
        if (typeof params.url === "string") this._url = params.url;
      }
      return;
    }
    if (method === "Page.domContentEventFired") {
      this._domContentFired = true;
      for (const fn of [...this._domContentWaiters]) fn();
      this._domContentWaiters.clear();
      return;
    }
    if (method === "Page.loadEventFired") {
      this._loadFired = true;
      for (const fn of [...this._loadWaiters]) fn();
      this._loadWaiters.clear();
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const type = String(params.type || "");
      const reqUrl = String(params.request?.url || "");
      if (
        type !== "WebSocket" &&
        type !== "EventSource" &&
        !/^(data|blob|about):/i.test(reqUrl) &&
        params.requestId
      ) {
        this._inFlight.set(params.requestId, Date.now());
        this._notifyIdleWaiters();
      }
      return;
    }
    if (method === "Network.responseReceived") {
      const res = params.response || {};
      const mime = String(res.mimeType || "").toLowerCase();
      if (params.requestId && (mime.includes("text/event-stream") || res.status === 101)) {
        this._inFlight.delete(params.requestId);
        this._notifyIdleWaiters();
      }
      const isMainDoc =
        params.type === "Document" &&
        ((this._pendingLoaderId && params.loaderId === this._pendingLoaderId) ||
          (!this._mainFrameId || params.frameId === this._mainFrameId));
      if (isMainDoc && typeof res.status === "number") {
        this._lastNavStatus = res.status;
        if (typeof res.url === "string") this._url = res.url;
      }
      this._emitter.emit("response", {
        status: () => Number(res.status || 0),
        url: () => String(res.url || ""),
      });
      return;
    }
    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      if (params.requestId && this._inFlight.delete(params.requestId)) {
        this._notifyIdleWaiters();
      }
      return;
    }
    if (method === "Network.webSocketCreated") {
      const wsEmitter = createTinyEmitter();
      const wsUrl = String(params.url || "");
      const wsObj = {
        url: () => wsUrl,
        on: (ev, fn) => wsEmitter.on(ev, fn),
        off: (ev, fn) => wsEmitter.off(ev, fn),
        once: (ev, fn) => wsEmitter.once(ev, fn),
        _emit: (ev, payload) => wsEmitter.emit(ev, payload),
      };
      this._wsByRequestId.set(params.requestId, wsObj);
      this._emitter.emit("websocket", wsObj);
      return;
    }
    if (method === "Network.webSocketFrameSent") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      wsObj?._emit("framesent", { payload: params.response?.payloadData ?? "" });
      return;
    }
    if (method === "Network.webSocketFrameReceived") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      wsObj?._emit("framereceived", { payload: params.response?.payloadData ?? "" });
      return;
    }
    if (method === "Network.webSocketFrameError") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      wsObj?._emit("socketerror", params.errorMessage || "WebSocket error");
      return;
    }
    if (method === "Network.webSocketClosed") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      this._wsByRequestId.delete(params.requestId);
      wsObj?._emit("close");
      return;
    }
    if (method === "Runtime.consoleAPICalled") {
      const rawType = String(params.type || "log");
      const text = (Array.isArray(params.args) ? params.args : [])
        .map(formatRemoteObject)
        .filter(Boolean)
        .join(" ");
      this._emitter.emit("console", {
        type: () => (rawType === "warning" ? "warning" : rawType),
        text: () => text,
      });
      return;
    }
    if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails || {};
      const msg =
        details.exception?.description ||
        details.text ||
        "Uncaught page exception";
      this._emitter.emit("pageerror", new Error(String(msg)));
    }
  }

  async waitForLoadState(state = "load", { timeout = 5000 } = {}) {
    const ms = Math.max(50, Number(timeout) || 5000);
    if (state === "domcontentloaded") {
      if (this._domContentFired) return;
      const waitPromise = new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this._domContentWaiters.delete(onEvent);
          if (err) reject(err);
          else resolve();
        };
        const onEvent = (err) => finish(err);
        const timer = setTimeout(() => finish(new Error("Timed out waiting for domcontentloaded")), ms);
        timer.unref?.();
        this._domContentWaiters.add(onEvent);
      });
      await waitPromise;
      return;
    }
    if (state === "load") {
      if (this._loadFired) return;
      await new Promise((resolve, reject) => {
        let done = false;
        const finish = (err) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this._loadWaiters.delete(onEvent);
          if (err) reject(err);
          else resolve();
        };
        const onEvent = (err) => finish(err);
        const timer = setTimeout(() => finish(new Error("Timed out waiting for load")), ms);
        timer.unref?.();
        this._loadWaiters.add(onEvent);
      });
      return;
    }
    if (state === "networkidle") {
      const quietMs = Math.min(500, ms);
      await new Promise((resolve, reject) => {
        let finished = false;
        let quietTimer = null;
        const finish = (err) => {
          if (finished) return;
          finished = true;
          if (quietTimer) clearTimeout(quietTimer);
          clearTimeout(hardTimer);
          this._idleWaiters.delete(waiter);
          if (err) reject(err);
          else resolve();
        };
        const waiter = {
          abort: (err) => finish(err),
          check: () => {
            if (this._inFlight.size === 0) {
              if (!quietTimer) {
                quietTimer = setTimeout(() => finish(), quietMs);
                quietTimer.unref?.();
              }
            } else if (quietTimer) {
              clearTimeout(quietTimer);
              quietTimer = null;
            }
          },
        };
        const hardTimer = setTimeout(() => finish(new Error("Timed out waiting for networkidle")), ms);
        hardTimer.unref?.();
        this._idleWaiters.add(waiter);
        waiter.check();
      });
    }
  }

  async goto(url, { waitUntil = "load", timeout = 12_000 } = {}) {
    const ms = Math.max(500, Number(timeout) || 12_000);
    this._loadFired = false;
    this._domContentFired = false;
    this._lastNavStatus = null;
    this._pendingLoaderId = null;

    let cancelWait = () => {};
    const waitPromise = new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this._loadWaiters.delete(onDone);
        this._domContentWaiters.delete(onDone);
      };
      const finish = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };
      cancelWait = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onDone = (err) => finish(err);
      const timer = setTimeout(() => finish(new Error(`Timed out navigating to ${url}`)), ms);
      timer.unref?.();
      if (waitUntil === "domcontentloaded") this._domContentWaiters.add(onDone);
      else this._loadWaiters.add(onDone);
    });
    // Avoid unhandled rejection if Page.navigate fails before awaiting waitPromise
    waitPromise.catch(() => {});

    let nav;
    try {
      nav = await this._send("Page.navigate", { url }, ms);
    } catch (err) {
      cancelWait();
      throw err;
    }
    if (nav?.errorText) {
      cancelWait();
      throw new Error(`Navigation to ${url} failed: ${nav.errorText}`);
    }
    if (nav?.frameId) this._mainFrameId = nav.frameId;
    if (nav?.loaderId) this._pendingLoaderId = nav.loaderId;
    this._url = url;

    // Same-document navigations (e.g. `#section` or identical URL) return no `loaderId`
    // and do NOT emit `Page.loadEventFired` / `Page.domContentEventFired`.
    if (!nav?.loaderId) {
      cancelWait();
      if (waitUntil === "networkidle") {
        await this.waitForLoadState("networkidle", { timeout: Math.min(3000, ms) }).catch(() => {});
      }
    } else if (waitUntil === "networkidle") {
      await waitPromise.catch(() => {});
      await this.waitForLoadState("networkidle", { timeout: Math.min(3000, ms) }).catch(() => {});
    } else {
      await waitPromise;
    }

    const liveHref = await this.evaluate("window.location.href").catch(() => null);
    if (typeof liveHref === "string" && liveHref) this._url = liveHref;

    const status = this._lastNavStatus ?? 200;
    const finalUrl = this._url;
    return {
      status: () => status,
      url: () => finalUrl,
    };
  }

  async title() {
    const val = await this.evaluate("document.title");
    return typeof val === "string" ? val : "";
  }

  async addStyleTag({ content }) {
    await this.evaluate(
      `(css => {
        const s = document.createElement("style");
        s.textContent = css;
        (document.head || document.documentElement).appendChild(s);
      })(${JSON.stringify(String(content || ""))})`,
    );
  }

  async evaluate(fnOrExpr, arg) {
    const expression =
      typeof fnOrExpr === "function"
        ? `(${fnOrExpr.toString()})(${arg !== undefined ? JSON.stringify(arg) : ""})`
        : String(fnOrExpr);
    const res = await this._send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Evaluation failed";
      throw new Error(String(msg));
    }
    return res?.result?.value;
  }

  async waitForTimeout(ms) {
    await new Promise((r) => {
      const t = setTimeout(r, Math.max(0, Number(ms) || 0));
      t.unref?.();
    });
  }

  async screenshot({ fullPage = false, clip = null, animations, optimizeForSpeed } = {}) {
    if (animations === "disabled") {
      await this.evaluate(
        `((id, css) => {
          if (document.getElementById(id)) return;
          const s = document.createElement("style");
          s.id = id;
          s.textContent = css;
          (document.head || document.documentElement).appendChild(s);
        })(${JSON.stringify(FREEZE_STYLE_ID)}, ${JSON.stringify(FREEZE_CSS)})`,
      ).catch(() => {});
    }
    const optSpeed =
      typeof optimizeForSpeed === "boolean"
        ? optimizeForSpeed
        : !this._browser.isHeadlessShell;

    let params;
    if (clip) {
      params = {
        format: "png",
        captureBeyondViewport: true,
        fromSurface: true,
        optimizeForSpeed: optSpeed,
        clip: {
          x: Number(clip.x) || 0,
          y: Number(clip.y) || 0,
          width: Math.max(1, Number(clip.width) || this._viewport.width),
          height: Math.max(1, Number(clip.height) || this._viewport.height),
          scale: 1,
        },
      };
    } else if (fullPage) {
      const width = this._viewport.width;
      let height = this._viewport.height;
      const docHeight = await this.evaluate(
        "Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0, window.innerHeight || 0)",
      ).catch(() => null);
      if (typeof docHeight === "number" && Number.isFinite(docHeight) && docHeight > height) {
        height = Math.ceil(docHeight);
      } else {
        try {
          const metrics = await this._send("Page.getLayoutMetrics");
          const content = metrics?.cssContentSize || metrics?.contentSize;
          if (content?.height > height) height = Math.ceil(content.height);
        } catch {
          /* keep viewport height */
        }
      }
      params = {
        format: "png",
        captureBeyondViewport: true,
        fromSurface: true,
        optimizeForSpeed: optSpeed,
        clip: { x: 0, y: 0, width, height, scale: 1 },
      };
    } else {
      params = {
        format: "png",
        fromSurface: true,
        optimizeForSpeed: optSpeed,
      };
    }

    const res = await this._send("Page.captureScreenshot", params);
    if (!res?.data) throw new Error("Page.captureScreenshot returned empty image data.");
    return Buffer.from(res.data, "base64");
  }

  locator(selector) {
    return new CdpLocator(this, { kind: "selector", value: String(selector) });
  }

  getByRole(role, opts = {}) {
    return new CdpLocator(this, {
      kind: "role",
      value: String(role),
      ...(opts?.name ? { name: String(opts.name) } : {}),
    });
  }

  getByLabel(label) {
    return new CdpLocator(this, { kind: "label", value: String(label) });
  }

  getByPlaceholder(placeholder) {
    return new CdpLocator(this, { kind: "placeholder", value: String(placeholder) });
  }

  getByText(text) {
    return new CdpLocator(this, { kind: "text", value: String(text) });
  }

  _markClosed() {
    if (this._closed) return;
    this._closed = true;
    const closedErr = new Error("CDP page closed.");
    for (const fn of [...this._loadWaiters]) fn(closedErr);
    this._loadWaiters.clear();
    for (const fn of [...this._domContentWaiters]) fn(closedErr);
    this._domContentWaiters.clear();
    for (const waiter of [...this._idleWaiters]) waiter.abort?.(closedErr);
    this._idleWaiters.clear();
    this._unsubscribe?.();
    this._wsByRequestId.clear();
    this._inFlight.clear();
    this._context._pages.delete(this);
    this._emitter.emit("close");
    this._emitter.clear();
  }

  async close() {
    if (this._closed) return;
    const targetId = this._targetId;
    this._markClosed();
    if (this._browser.isConnected()) {
      await this._browser.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  }
}

export class CdpContext {
  constructor(browser, browserContextId, opts = {}) {
    this._browser = browser;
    this._browserContextId = browserContextId;
    this._opts = opts;
    this._pages = new Set();
    this._hadPages = false;
    this._closed = false;
  }

  async newPage() {
    if (this._closed) throw new Error("CDP context is closed.");
    const { targetId } = await this._browser.send("Target.createTarget", {
      url: "about:blank",
      browserContextId: this._browserContextId,
    });
    const { sessionId } = await this._browser.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });

    const vp = this._opts.viewport || { width: 1440, height: 900 };
    const dpr = Number(this._opts.deviceScaleFactor) || 1;
    const page = new CdpPage(this, {
      targetId,
      sessionId,
      viewport: vp,
      deviceScaleFactor: dpr,
    });
    this._pages.add(page);
    this._hadPages = true;

    try {
      const setupCalls = [
        page._send("Page.enable"),
        page._send("Runtime.enable"),
        page._send("Network.enable"),
        page._send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: dpr,
          mobile: Boolean(this._opts.isMobile),
        }),
      ];
      if (this._opts.hasTouch) {
        setupCalls.push(page._send("Emulation.setTouchEmulationEnabled", { enabled: true }));
      }
      if (this._opts.colorScheme === "light" || this._opts.colorScheme === "dark") {
        setupCalls.push(
          page._send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-color-scheme", value: this._opts.colorScheme }],
          }),
        );
      }
      if (this._opts.ignoreHTTPSErrors) {
        setupCalls.push(
          page._send("Security.setIgnoreCertificateErrors", { ignore: true }).catch(() => {}),
        );
      }

      const ss = this._opts.storageState;
      if (ss && typeof ss === "object") {
        const cookies = (Array.isArray(ss.cookies) ? ss.cookies : [])
          .map(normalizeCookieForCdp)
          .filter(Boolean);
        if (cookies.length > 0) {
          setupCalls.push(page._send("Network.setCookies", { cookies }));
        }
        const lsScript = buildLocalStorageSeedScript(ss.origins);
        if (lsScript) {
          setupCalls.push(page._send("Page.addScriptToEvaluateOnNewDocument", { source: lsScript }));
        }
      }

      await Promise.all(setupCalls);
      return page;
    } catch (err) {
      await page.close().catch(() => {});
      throw err;
    }
  }

  async storageState() {
    if (this._closed || !this._browser.isConnected()) {
      throw new Error("CDP context or browser is closed.");
    }
    if (this._hadPages && this._pages.size === 0) {
      throw new Error("All pages in CDP context are closed.");
    }
    let cookies = [];
    try {
      const res = await this._browser.send("Storage.getCookies", {
        browserContextId: this._browserContextId,
      });
      if (Array.isArray(res?.cookies)) cookies = res.cookies;
    } catch (err) {
      // Never swallow browser/context disconnect errors — callers like captureSessionLogin
      // rely on rejection to preserve the last good snapshot when the user closes the window.
      if (this._closed || !this._browser.isConnected()) throw err;
      const firstPage = this._pages.values().next().value;
      if (!firstPage || firstPage._closed) throw err;
      const res = await firstPage._send("Network.getAllCookies");
      if (Array.isArray(res?.cookies)) cookies = res.cookies;
    }

    if (this._closed || !this._browser.isConnected()) {
      throw new Error("CDP context or browser closed during storageState().");
    }
    const originMap = new Map();
    for (const page of [...this._pages]) {
      if (page._closed) continue;
      let snap = null;
      try {
        snap = await page.evaluate(
          `(() => {
            try {
              const origin = window.location.origin;
              if (!origin || origin === "null" || !/^https?:\\/\\//i.test(origin)) return null;
              const items = [];
              for (let i = 0; i < window.localStorage.length; i++) {
                const name = window.localStorage.key(i);
                if (name !== null) items.push({ name, value: String(window.localStorage.getItem(name) ?? "") });
              }
              return { origin, localStorage: items };
            } catch {
              return null;
            }
          })()`,
        );
      } catch (err) {
        if (this._closed || !this._browser.isConnected() || page._closed) throw err;
        snap = null;
      }
      if (snap?.origin && Array.isArray(snap.localStorage)) {
        originMap.set(snap.origin, snap);
      }
    }
    if (this._closed || !this._browser.isConnected()) {
      throw new Error("CDP context or browser closed during storageState().");
    }
    return {
      cookies,
      origins: [...originMap.values()],
    };
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    this._browser._contexts.delete(this);
    const pages = [...this._pages];
    this._pages.clear();
    await Promise.allSettled(pages.map((p) => p.close().catch(() => {})));
    if (this._browser.isConnected()) {
      await this._browser
        .send("Target.disposeBrowserContext", { browserContextId: this._browserContextId })
        .catch(() => {});
    }
  }
}

export class CdpBrowser {
  constructor({
    ws,
    child = null,
    userDataDir = null,
    isHeadlessShell = false,
    executablePath = null,
    signal = null,
  }) {
    this._ws = ws;
    this._child = child;
    this._userDataDir = userDataDir;
    this.isHeadlessShell = Boolean(isHeadlessShell);
    this.executablePath = executablePath;
    this._nextId = 0;
    this._pending = new Map();
    this._sessionHandlers = new Map();
    this._contexts = new Set();
    this._emitter = createTinyEmitter();
    this._connected = true;
    this._closing = false;
    this._closed = false;
    this._closePromise = null;
    this._signal = signal;

    this._onAbort = () => {
      void this.close().catch(() => {});
    };
    if (this._signal) {
      if (this._signal.aborted) {
        void this.close().catch(() => {});
      } else {
        this._signal.addEventListener("abort", this._onAbort, { once: true });
      }
    }

    const onMessage = (ev) => {
      let msg;
      try {
        const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8");
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const entry = this._pending.get(msg.id);
        if (!entry) return;
        this._pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }
      if (typeof msg.method === "string") {
        if (msg.method === "Target.targetDestroyed" && msg.params?.targetId) {
          for (const ctx of this._contexts) {
            for (const page of [...ctx._pages]) {
              if (page._targetId === msg.params.targetId) page._markClosed();
            }
          }
        }
        const key = msg.sessionId || "__browser__";
        const handlers = this._sessionHandlers.get(key);
        if (handlers) {
          for (const fn of [...handlers]) {
            try {
              fn(msg.method, msg.params || {});
            } catch {
              /* isolate session handler errors */
            }
          }
        }
      }
    };

    const onDisconnect = () => {
      if (!this._connected) return;
      this._connected = false;
      for (const [id, entry] of this._pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP WebSocket connection closed."));
        this._pending.delete(id);
      }
      for (const ctx of this._contexts) {
        for (const page of [...ctx._pages]) {
          page._markClosed();
        }
      }
      this._emitter.emit("disconnected");
    };

    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onDisconnect);
    ws.addEventListener("error", onDisconnect);
    child?.once?.("exit", onDisconnect);
  }

  on(event, fn) {
    this._emitter.on(event, fn);
    return this;
  }

  once(event, fn) {
    this._emitter.once(event, fn);
    return this;
  }

  off(event, fn) {
    this._emitter.off(event, fn);
    return this;
  }

  isConnected() {
    return Boolean(!this._closed && !this._closing && this._connected && this._ws && this._ws.readyState === 1);
  }

  _registerSession(sessionId, handler) {
    let set = this._sessionHandlers.get(sessionId);
    if (!set) {
      set = new Set();
      this._sessionHandlers.set(sessionId, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) this._sessionHandlers.delete(sessionId);
    };
  }

  _sendRaw(method, params = {}, sessionId = null, timeoutMs = 30_000) {
    if (this._closed || !this._connected || !this._ws || this._ws.readyState !== 1) {
      return Promise.reject(new Error(`CDP browser is not connected (calling ${method}).`));
    }
    const id = ++this._nextId;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pending.delete(id)) {
          reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms.`));
        }
      }, timeoutMs);
      timer.unref?.();
      this._pending.set(id, { resolve, reject, timer });
      try {
        this._ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  send(method, params = {}, sessionId = null, timeoutMs = 30_000) {
    if (!this.isConnected()) {
      return Promise.reject(new Error(`CDP browser is not connected (calling ${method}).`));
    }
    return this._sendRaw(method, params, sessionId, timeoutMs);
  }

  async newContext(opts = {}) {
    if (this._closed || this._closing) throw new Error("CDP browser is closed.");
    const { browserContextId } = await this.send("Target.createBrowserContext", {
      disposeOnDetach: true,
    });
    const ctx = new CdpContext(this, browserContextId, opts);
    this._contexts.add(ctx);
    return ctx;
  }

  close() {
    if (this._closePromise) return this._closePromise;
    this._closing = true;
    this._signal?.removeEventListener("abort", this._onAbort);
    this._closePromise = (async () => {
      if (!this._closed && this._connected && this._ws && this._ws.readyState === 1) {
        await this._sendRaw("Browser.close", {}, null, 500).catch(() => {});
      }
      this._closed = true;
      this._connected = false;
      for (const [id, entry] of this._pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP browser closed."));
        this._pending.delete(id);
      }
      try {
        this._ws?.close?.();
      } catch {
        /* ignore */
      }
      if (this._child && this._child.exitCode === null) {
        const exited = new Promise((resolve) => {
          const t = setTimeout(resolve, 1800);
          t.unref?.();
          this._child.once("exit", () => {
            clearTimeout(t);
            resolve();
          });
        });
        killProcessGroup(this._child);
        await exited;
      }
      if (this._userDataDir) {
        try {
          rmSync(this._userDataDir, { recursive: true, force: true });
        } catch {
          /* ignore transient file locks on teardown */
        }
      }
      this._emitter.clear();
    })();
    return this._closePromise;
  }
}

function connectWebSocket(wsUrl, timeoutMs = 10_000, signal = null) {
  return new Promise((resolve, reject) => {
    const WS = globalThis.WebSocket;
    if (!WS) return reject(new Error("WebSocket is not available in this runtime."));
    if (signal?.aborted) return reject(new Error("CDP browser launch aborted."));
    let settled = false;
    const ws = new WS(wsUrl);
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (err) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(err);
      } else {
        resolve(val);
      }
    };
    const onAbort = () => finish(new Error("CDP browser launch aborted."));
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish(new Error("Timed out connecting to Chromium CDP socket.")), timeoutMs);
    timer.unref?.();
    ws.addEventListener("open", () => finish(null, ws), { once: true });
    ws.addEventListener("error", () => finish(new Error(`Failed connecting to CDP WebSocket at ${wsUrl}`)), {
      once: true,
    });
  });
}

export async function launchCdpBrowser({
  headless = true,
  spki = null,
  extraArgs = [],
  executablePath = null,
  isHeadlessShell = null,
  timeoutMs = 15_000,
  signal = null,
  env = process.env,
} = {}) {
  if (signal?.aborted) throw new Error("CDP browser launch aborted.");
  const discovered = executablePath
    ? {
        executablePath,
        isHeadlessShell:
          typeof isHeadlessShell === "boolean"
            ? isHeadlessShell
            : HEADLESS_SHELL_NAME_RE.test(basename(executablePath)),
        source: "explicit",
      }
    : findChromiumBinary({ headless, env });

  if (!discovered?.executablePath) {
    throw new Error(
      "Could not find a Chromium or Chrome binary. Install Google Chrome or set DISPOSABL_CHROME_BIN.",
    );
  }

  const userDataDir = mkdtempSync(join(os.tmpdir(), "disposabl-cdp-"));
  const baseFlags = [
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-extensions",
    "--disable-component-update",
    "--metrics-recording-only",
    "--password-store=basic",
    "--use-mock-keychain",
  ];
  const modeFlags = headless
    ? discovered.isHeadlessShell
      ? []
      : ["--headless=new"]
    : [];
  const spkiFlags =
    spki && !extraArgs.some((a) => a.startsWith("--ignore-certificate-errors-spki-list="))
      ? [`--ignore-certificate-errors-spki-list=${spki}`]
      : [];
  const args = [...baseFlags, ...modeFlags, ...extraArgs, ...spkiFlags];

  const child = spawn(discovered.executablePath, args, {
    detached: !IS_WIN,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
    env,
  });

  const cleanupFailedLaunch = () => {
    killProcessGroup(child);
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  let wsUrl;
  try {
    wsUrl = await new Promise((resolveUrl, rejectUrl) => {
      let settled = false;
      let stderrTail = "";
      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        child.stderr?.off("data", onStderr);
        child.stderr?.resume?.();
        child.off("error", onError);
        child.off("exit", onExit);
        if (err) rejectUrl(err);
        else resolveUrl(val);
      };
      const onStderr = (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-4096);
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrTail);
        if (m) finish(null, m[1]);
      };
      const onError = (err) => finish(err);
      const onExit = (code, sig) => {
        const tail = stderrTail.trim().split(/\r?\n/).slice(-4).join(" | ").slice(0, 260);
        finish(
          new Error(
            `Chromium exited before DevTools ready (code=${code ?? "null"}, signal=${sig ?? "null"})${tail ? `: ${tail}` : ""}`,
          ),
        );
      };
      const onAbort = () => finish(new Error("CDP browser launch aborted."));
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        finish(new Error(`Timed out waiting for Chromium DevTools endpoint (${timeoutMs}ms).`));
      }, timeoutMs);
      timer.unref?.();
      child.once("error", onError);
      child.once("exit", onExit);
      child.stderr?.on("data", onStderr);
    });

    const ws = await connectWebSocket(wsUrl, Math.min(10_000, timeoutMs), signal);
    const browser = new CdpBrowser({
      ws,
      child,
      userDataDir,
      isHeadlessShell: discovered.isHeadlessShell,
      executablePath: discovered.executablePath,
      signal,
    });
    // Enable target discovery notifications so Target.targetDestroyed cleans up closed tabs (e.g. headed login)
    await browser.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
    return browser;
  } catch (err) {
    cleanupFailedLaunch();
    throw err;
  }
}
