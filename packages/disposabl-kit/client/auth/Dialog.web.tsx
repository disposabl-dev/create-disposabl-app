import { useRouter } from 'one'
import { Dialog } from 'one/ui'
import type { ReactNode } from 'react'
import { CancelAction, useDialogClose } from './client'
import { AppLogo } from '../AppLogo'

export const AUTH_OVERLAY_CLASS =
  'auth-overlay data-[open]:not-[[open]]:block data-[open]:not-[[open]]:z-[2]'
export const AUTH_BACKDROP_CLASS =
  'bg-[light-dark(rgba(16,26,50,0.38),rgba(1,7,22,0.67))]'
export const AUTH_DIALOG_CLASS =
  'relative box-border w-[min(364px,calc(100%-20px-env(safe-area-inset-left)-env(safe-area-inset-right)))] max-w-none max-h-[calc(100%-20px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] overflow-auto overscroll-contain rounded-[calc(var(--radius,12px)+2px)] border border-border bg-card p-[21px] font-sans text-card-foreground shadow-[0_16px_64px_rgba(5,11,26,0.14)] outline-none wrap-anywhere [margin:env(safe-area-inset-top)_env(safe-area-inset-right)_env(safe-area-inset-bottom)_env(safe-area-inset-left)] [&>[role=status]]:grid [&>[role=status]]:min-h-[min(40dvh,280px)] [&>[role=status]]:place-items-center [&>[role=status]]:m-0 [&>[role=status]]:text-center [&>[role=status]]:text-sm [&>[role=status]]:text-muted-foreground [&>.app-logo]:mx-auto [&>.app-logo]:mb-2 [&>.app-logo]:block [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-ring'

export function AccountDialog({
  label,
  children,
  onClose,
}: {
  label: string
  children: ReactNode
  onClose?: () => void
}) {
  const router = useRouter()
  const { action, dismiss } = useDialogClose(onClose ?? (() => router.replace('/')))
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
      initialFocus="popup"
    >
      <Dialog.Viewport className={AUTH_OVERLAY_CLASS} aria-label={label}>
        <Dialog.Backdrop className={AUTH_BACKDROP_CLASS} />
        <Dialog.Popup className={AUTH_DIALOG_CLASS}>
          <Dialog.Close
            className="absolute top-1.5 right-1.5 grid h-11 w-11 cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 text-muted-foreground hover:text-card-foreground"
            data-choice="close"
            aria-label="Close"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3.5 3.5l9 9m0-9-9 9"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </Dialog.Close>
          <AppLogo />
          <CancelAction.Provider value={action}>{children}</CancelAction.Provider>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
