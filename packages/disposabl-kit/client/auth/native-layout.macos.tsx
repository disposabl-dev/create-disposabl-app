import { Slot } from 'one'
import { project } from '../../features'

export const isMobilePlatform = false

if (project.platforms?.includes('macos')) {
  void import('@disposabl/kit/macos').then(({ AppMenu }) => AppMenu.install())
}

export function NativeRootLayout() {
  return <Slot />
}
