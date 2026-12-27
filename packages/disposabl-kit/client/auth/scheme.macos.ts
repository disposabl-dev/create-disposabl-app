import { One, useSystemScheme } from 'one'
import { useWindow } from 'one/desktop'
import { useCallback, useEffect, useState } from 'react'

export type SchemeSetting = 'system' | 'light' | 'dark'
export type ResolvedScheme = 'light' | 'dark'

const SCHEME_KEY = 'disposabl.macos.scheme'

function readSavedScheme(): SchemeSetting {
  try {
    const raw = One.Storage.getItem(SCHEME_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch { /* ignore outside storage context */ }
  return 'system'
}

export function useAppScheme(): { setting: SchemeSetting; value: ResolvedScheme; set: (next: SchemeSetting) => void; canToggle: boolean } {
  const system = useSystemScheme(), win = useWindow()
  const [setting, setSetting] = useState<SchemeSetting>(readSavedScheme)

  useEffect(() => { try { win.setAppearance(setting) } catch { /* outside desktop window */ } }, [setting, win])

  const set = useCallback((next: SchemeSetting) => {
    setSetting(next)
    try { One.Storage.setItem(SCHEME_KEY, next) } catch { /* ignore */ }
    try { win.setAppearance(next) } catch { /* ignore */ }
  }, [win])

  const value: ResolvedScheme = setting === 'system' ? (system === 'dark' ? 'dark' : 'light') : setting
  return { setting, value, set, canToggle: true }
}
