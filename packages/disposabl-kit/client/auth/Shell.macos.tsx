import { project } from '../../features'
import { macOS } from 'one/macos'
import { Dialog } from 'one/ui'
import type { PanelProps } from './Native'

export { Slot as Layout } from 'one'

if (project.platforms?.includes('macos')) {
  void import('@disposabl/kit/macos').then(({ AppMenu }) => AppMenu.install())
}

// Leave the mobile screens and their assets out of the desktop bundle.
export const mobile = undefined

export function CloseButton({ onClose }: { onClose: () => void; scheme?: string }) {
  return (
    <macOS.Button
      title=""
      accessibilityLabel="Close"
      systemImage="xmark"
      bordered={false}
      onPress={onClose}
      className="absolute top-0 right-0 h-12 w-12"
    />
  )
}

export function Panel({ children }: PanelProps) {
  return (
    <Dialog.Viewport className="bg-card">
      <Dialog.Backdrop />
      <Dialog.Popup className="overflow-y-auto bg-card">{children}</Dialog.Popup>
    </Dialog.Viewport>
  )
}
