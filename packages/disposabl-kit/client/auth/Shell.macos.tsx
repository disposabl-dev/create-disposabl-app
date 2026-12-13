import project from '../../../../disposabl.json'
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
      style={{ position: 'absolute', width: 48, height: 48, top: -10, right: -12 }}
    />
  )
}

export function Panel({ children }: PanelProps) {
  return (
    <Dialog.Viewport style={{ backgroundColor: 'var(--app-background)' }}>
      <Dialog.Backdrop />
      <Dialog.Popup style={{ padding: 24, backgroundColor: 'var(--app-background)' }}>
        {children}
      </Dialog.Popup>
    </Dialog.Viewport>
  )
}
