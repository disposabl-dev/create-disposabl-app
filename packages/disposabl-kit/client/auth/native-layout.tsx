import { SchemeProvider, Slot, getUserScheme, setUserScheme } from 'one'
import { useEffect } from 'react'

export const isMobilePlatform = true

export function NativeRootLayout(_props: { installMacMenu?: boolean }) {
  useEffect(() => {
    // Apply the stored appearance to the system sheet on cold launch.
    try {
      setUserScheme(getUserScheme().setting)
    } catch {
      // Appearance bridge may be unavailable on some simulators.
    }
  }, [])
  return (
    <SchemeProvider>
      <Slot />
    </SchemeProvider>
  )
}
