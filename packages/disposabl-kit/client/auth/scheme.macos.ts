import { One, useSystemScheme } from "one";
import { useWindow } from "one/desktop";
import { useCallback, useEffect, useSyncExternalStore } from "react";

export type SchemeSetting = "system" | "light" | "dark";
export type ResolvedScheme = "light" | "dark";

const SCHEME_KEY = "disposabl.macos.scheme";
const listeners = new Set<() => void>();
let currentSetting: SchemeSetting | null = null;

function getSavedScheme(): SchemeSetting {
  if (currentSetting) return currentSetting;
  try {
    const raw = One.Storage.getItem(SCHEME_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return (currentSetting = raw);
  } catch {
    /* ignore outside storage context */
  }
  return (currentSetting = "system");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppScheme(): {
  setting: SchemeSetting;
  value: ResolvedScheme;
  set: (next: SchemeSetting) => void;
  canToggle: boolean;
} {
  const system = useSystemScheme();
  let win: ReturnType<typeof useWindow> | null = null;
  try {
    win = useWindow();
  } catch {
    /* outside desktop window (e.g. routes.ts without desktop config) */
  }
  const setting = useSyncExternalStore<SchemeSetting>(subscribe, getSavedScheme, () => "system");

  useEffect(() => {
    if (setting === "system" || !win) return;
    try {
      win.setAppearance(setting);
    } catch {
      /* outside desktop window */
    }
  }, [setting, win]);

  const set = useCallback(
    (next: SchemeSetting) => {
      currentSetting = next;
      try {
        One.Storage.setItem(SCHEME_KEY, next);
      } catch {
        /* ignore */
      }
      try {
        win?.setAppearance(next);
      } catch {
        /* ignore */
      }
      for (const l of listeners) l();
    },
    [win],
  );

  const value: ResolvedScheme =
    setting === "system" ? (system === "dark" ? "dark" : "light") : setting;
  return { setting, value, set, canToggle: true };
}
