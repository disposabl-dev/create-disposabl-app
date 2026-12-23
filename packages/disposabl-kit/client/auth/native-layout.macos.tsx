import { Slot } from 'one'
import { useEffect } from 'react'

export const isMobilePlatform = false

export function NativeRootLayout({ installMacMenu = false }: { installMacMenu?: boolean }) {
  useEffect(() => {
    if (installMacMenu) {
      void import('@disposabl/kit/macos').then(({ AppMenu }) => AppMenu.install())
    }
  }, [installMacMenu])
  return <Slot />
}
