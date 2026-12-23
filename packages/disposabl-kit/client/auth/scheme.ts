import { useUserScheme } from 'one'

export type SchemeSetting = 'system' | 'light' | 'dark'
export type ResolvedScheme = 'light' | 'dark'

export function useAppScheme(): {
  setting: SchemeSetting
  value: ResolvedScheme
  set: (next: SchemeSetting) => void
} {
  const { setting, value, set } = useUserScheme()
  return {
    setting,
    value,
    set: (next) => {
      try {
        set(next)
      } catch {
        // Appearance bridge may be unavailable on some simulators.
      }
    },
  }
}
