import { Dialog } from 'one/ui'
import { AUTH_BACKDROP_CLASS, AUTH_DIALOG_CLASS, AUTH_OVERLAY_CLASS } from '../auth/Dialog.web'
import { FeedbackForm, type FeedbackApi } from './Feedback'

export function FeedbackDialog({
  api,
  open,
  onOpenChange,
}: {
  api: FeedbackApi
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Viewport className={AUTH_OVERLAY_CLASS} aria-label="Report a bug or feedback">
        <Dialog.Backdrop className={AUTH_BACKDROP_CLASS} />
        <Dialog.Popup className={AUTH_DIALOG_CLASS}>
          {open ? <FeedbackForm api={api} onClose={() => onOpenChange(false)} /> : null}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
