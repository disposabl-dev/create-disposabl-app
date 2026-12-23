import { useEffect } from 'react'
import { useReducedMotion, useWindowSize, useKeyboardValues, useSystemScheme } from 'one'
import { Android } from 'one/android'
import { addAndroidBackHandler } from 'one/android/back'
import { Button, Focus } from 'one/ui'
import { useValue, Values } from 'one/values'
import type { PanelProps } from './Native'
import { Layout as MobileLayout } from '../welcome/Mobile'

export { mobile } from '../welcome/Mobile'

// Android chooses status bar icons from the system theme, even with an in-app override.
export function Layout() {
  const system = useSystemScheme()
  return (
    <>
      <MobileLayout />
      <div
        aria-hidden="true"
        className={system === 'dark' ? 'scheme-dark' : 'scheme-light'}
        style={{
          position: 'absolute',
          inset: '0 0 auto',
          height: 'env(safe-area-inset-top, 0px)',
          pointerEvents: 'none',
          backgroundColor: 'var(--background, light-dark(#faf9f6, #0c1220))',
        }}
      />
    </>
  )
}

export function CloseButton({ onClose, scheme }: { onClose: () => void; scheme?: string }) {
  return (
    <Android.IconButton
      colors={{ contentColor: scheme === 'dark' ? '#f8f5ef' : '#101a32' }}
      accessibilityLabel="Close"
      onClick={onClose}
      style={{ position: 'absolute', width: 48, height: 48, top: 0, right: 0 }}
    >
      <Android.Icon name="close" />
    </Android.IconButton>
  )
}

// Android's system sheet always uses the device theme around the app's content.
// Present inside the activity so the color continues under the navigation bar.
export function Panel(props: PanelProps) {
  return props.open ? <Sheet {...props} /> : null
}

function Sheet({ children, scheme, dismiss }: PanelProps) {
  const keyboard = useKeyboardValues()
  useEffect(() => addAndroidBackHandler(dismiss), [dismiss])
  const { height } = useWindowSize()
  const reduced = useReducedMotion()
  const y = useValue(reduced ? 0 : height)
  useEffect(() => {
    if (!reduced) void y.setSource(Values.timing(0, { duration: 285, easing: [0.16, 1, 0.3, 1] }))
  }, [y, reduced])
  return (
    <Focus.Scope
      contain
      restore
      role="dialog"
      aria-modal="true"
      aria-label="Account"
      className={
        scheme === 'dark'
          ? 'scheme-dark [&_.app-logo]:rounded-[20%] [&_.app-logo]:[filter:var(--app-logo-dark-filter,invert(1)_hue-rotate(180deg))]'
          : scheme === 'light'
            ? 'scheme-light'
            : undefined
      }
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        backgroundColor: 'rgba(0,0,0,0.48)',
      }}
    >
      <Button
        aria-label="Dismiss"
        tabIndex={-1}
        onClick={dismiss}
        style={{ flex: 1, backgroundColor: 'transparent', border: 0 }}
      />
      <div
        motion={{ y, marginBottom: keyboard.height }}
        style={{
          display: 'flex',
          flexDirection: 'column',
          maxHeight: '90%',
          minHeight: 0,
          flexShrink: 1,
          overflowY: 'auto',
          backgroundColor: 'var(--card, var(--background))',
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
        }}
      >
        {children}
      </div>
    </Focus.Scope>
  )
}
