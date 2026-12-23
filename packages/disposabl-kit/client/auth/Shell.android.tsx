import { useEffect } from 'react'
import { useReducedMotion, useWindowSize, useKeyboardValues, useSystemScheme } from 'one'
import { Android } from 'one/android'
import { addAndroidBackHandler } from 'one/android/back'
import { Button, Focus } from 'one/ui'
import { useValue, Values } from 'one/values'
import type { PanelProps } from './Native'
import { Layout as MobileLayout } from './Mobile'

export { mobile } from './Mobile'

// Android chooses status bar icons from the system theme, even with an in-app override.
export function Layout() {
  const system = useSystemScheme()
  return (
    <>
      <MobileLayout />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-[env(safe-area-inset-top,0px)] bg-background ${system === 'dark' ? 'scheme-dark' : 'scheme-light'}`}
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
      className="absolute top-0 right-0 h-12 w-12"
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
      className={`absolute inset-0 flex flex-col justify-end bg-black/48 pt-[env(safe-area-inset-top,0px)] ${scheme === 'dark' ? 'scheme-dark' : scheme === 'light' ? 'scheme-light' : ''}`}
    >
      <Button
        aria-label="Dismiss"
        tabIndex={-1}
        onClick={dismiss}
        className="flex-1 border-0 bg-transparent"
      />
      <div
        motion={{ y, marginBottom: keyboard.height }}
        className="flex max-h-[90%] min-h-0 shrink flex-col overflow-y-auto rounded-t-[28px] bg-card"
      >
        {children}
      </div>
    </Focus.Scope>
  )
}
