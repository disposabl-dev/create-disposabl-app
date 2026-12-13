import { iOS } from 'one/ios'
import { Dialog } from 'one/ui'
import type { PanelProps } from './Native'

export { Layout, mobile } from '../welcome/Mobile'

export function CloseButton({ onClose }: { onClose: () => void; scheme?: string }) {
  return (
    <iOS.Button
      accessibilityLabel="Close"
      systemImage="xmark"
      onPress={onClose}
      swiftStyle={{ buttonStyle: 'glass', buttonBorderShape: 'circle' }}
      style={{ position: 'absolute', width: 48, height: 48, top: 0, right: 0 }}
    />
  )
}

export function Panel({ children, scheme }: PanelProps) {
  return (
    <Dialog.Viewport nativeSheet={{ presentationDragIndicator: 'visible' }}>
      <Dialog.Popup
        className={'mobile-' + scheme}
        style={{
          overflowY: 'auto',
          padding: '6px 22px calc(24px + env(safe-area-inset-bottom, 0px))',
          backgroundColor: 'var(--app-background)',
        }}
      >
        {children}
      </Dialog.Popup>
    </Dialog.Viewport>
  )
}
