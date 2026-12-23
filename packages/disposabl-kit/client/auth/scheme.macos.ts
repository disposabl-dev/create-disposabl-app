export type SchemeSetting = 'system' | 'light' | 'dark'
export type ResolvedScheme = 'light' | 'dark'

export function useAppScheme(): {
  setting: SchemeSetting
  value: ResolvedScheme
  set: (next: SchemeSetting) => void
} {
  return {
    setting: 'system',
    value: 'light',
    set: () => {},
  }
}
