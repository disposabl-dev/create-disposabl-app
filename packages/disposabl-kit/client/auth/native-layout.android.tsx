import { SchemeProvider, Slot, getUserScheme, setUserScheme, useSystemScheme } from 'one'
import { useEffect } from 'react'

export const isMobilePlatform = true

// Android chooses status bar icons from the system theme, even with an in-app override.
export function NativeRootLayout() {
  const system = useSystemScheme()
  useEffect(() => {
    try {
      setUserScheme(getUserScheme().setting)
    } catch {
      // Appearance bridge may be unavailable on some Android simulators.
    }
  }, [])
  return (
    <>
      <SchemeProvider>
        <Slot />
      </SchemeProvider>
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-[env(safe-area-inset-top,0px)] bg-background ${system === 'dark' ? 'scheme-dark' : 'scheme-light'}`}
      />
    </>
  )
}
