import { iOS } from 'one/ios'
import { Dialog } from 'one/ui'
import type { PanelProps } from './Native'

export { Layout, mobile } from './Mobile'

export function CloseButton({ onClose }: { onClose: () => void; scheme?: string }) {
  return (
    <iOS.Button
      accessibilityLabel="Close"
      systemImage="xmark"
      onPress={onClose}
      swiftStyle={{ controlSize: 'large', buttonStyle: 'glass', buttonBorderShape: 'circle' }}
      style={{ position: 'absolute', width: 48, height: 48, top: 0, right: 0 }}
    />
  )
}

export function Panel({ children, scheme }: PanelProps) {
  return (
    <Dialog.Viewport nativeSheet={{ presentationDragIndicator: 'visible' }}>
      <Dialog.Popup
        className={`overflow-y-auto bg-card ${scheme === 'dark' ? 'scheme-dark' : scheme === 'light' ? 'scheme-light' : ''}`}
      >
        {children}
      </Dialog.Popup>
    </Dialog.Viewport>
  )
}
