import { useMutation } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { platform as onePlatform, usePathname } from 'one'
import { Button, Dialog, TextArea } from 'one/ui'
import { useState } from 'react'
import { pickFiles, type PickedFile } from './picker'

const MAX_FILES = 5

const FEEDBACK_BTN =
  'box-border min-h-10 cursor-pointer rounded-[calc(var(--radius,12px)-2px)] border border-input bg-background px-3.5 py-2 font-sans text-sm font-semibold text-foreground hover:enabled:opacity-85 disabled:opacity-55'
const FEEDBACK_PRIMARY =
  'box-border min-h-10 cursor-pointer rounded-[calc(var(--radius,12px)-2px)] border-0 bg-primary px-3.5 py-2 font-sans text-sm font-semibold text-primary-foreground hover:enabled:opacity-85 disabled:opacity-55'

export type FeedbackApi = {
  uploadUrl: FunctionReference<'mutation', 'public', Record<string, never>, { uploadUrl: string; maxBytes: number }>
  submit: FunctionReference<'mutation', 'public', Record<string, unknown>, { accepted: true; reportId: string }>
}

export function FeedbackForm({ api, onClose }: { api: FeedbackApi; onClose: () => void }) {
  const route = usePathname()
  const getUploadUrl = useMutation(api.uploadUrl)
  const submitReport = useMutation(api.submit)
  const [kind, setKind] = useState<'bug' | 'feedback'>('bug')
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<PickedFile[]>([])
  const [busy, setBusy] = useState(false)
  const [reportId, setReportId] = useState('')
  const [error, setError] = useState('')

  const trimmed = message.trim()
  const canSubmit = !busy && trimmed.length > 0 && trimmed.length <= 16_000

  async function attach() {
    if (busy || files.length >= MAX_FILES) return
    setError('')
    try {
      const picked = await pickFiles()
      setFiles((prev) => [...prev, ...picked.filter((f) => !prev.some((p) => p.id === f.id))].slice(0, MAX_FILES))
    } catch {
      setError('Couldn’t attach files.')
    }
  }

  async function submit() {
    if (!canSubmit) return
    setBusy(true)
    setError('')
    try {
      const attachments = await Promise.all(
        files.slice(0, MAX_FILES).map(async (file) => {
          const [{ uploadUrl, maxBytes }, bytes] = await Promise.all([getUploadUrl({}), file.read()])
          if (!bytes.byteLength || bytes.byteLength > maxBytes) throw new Error(`${file.name} exceeds 10 MB.`)
          const up = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': file.type }, body: bytes })
          const json = up.ok ? ((await up.json().catch(() => null)) as { storageId?: string } | null) : null
          if (!json?.storageId) throw new Error(`Couldn’t upload ${file.name}.`)
          return { storageId: json.storageId, filename: file.name, contentType: file.type }
        }),
      )
      const platform = onePlatform ?? 'web'
      const res = await submitReport({
        kind,
        message: trimmed,
        source: 'human',
        platform,
        context: JSON.stringify({ route, platform }),
        ...(attachments.length ? { attachments } : {}),
      })
      setReportId(res.reportId)
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Couldn’t send report.')
    } finally {
      setBusy(false)
    }
  }

  if (reportId) {
    return (
      <div className="box-border flex w-full flex-col gap-3 font-sans text-foreground">
        <h2 className="m-0 text-xl font-bold tracking-[-0.4px]">Thanks for reporting</h2>
        <p className="m-0 text-xs leading-[17px] text-muted-foreground" role="status">
          Your report has been queued. Reference: {reportId}
        </p>
        <div className="flex flex-row items-center justify-end gap-2">
          <Button className={FEEDBACK_PRIMARY} onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="box-border flex w-full flex-col gap-3 font-sans text-foreground">
      <h2 className="m-0 text-xl font-bold tracking-[-0.4px]">Report a bug or feedback</h2>
      <div
        className="flex flex-row items-center gap-1 rounded-[calc(var(--radius,12px)-2px)] border border-border bg-muted p-[3px]"
        role="group"
        aria-label="Report type"
      >
        {(['bug', 'feedback'] as const).map((item) => (
          <Button
            key={item}
            className={
              kind === item
                ? 'min-h-[34px] flex-1 cursor-pointer rounded-[calc(var(--radius,12px)-5px)] border border-border bg-card px-2.5 py-1.5 text-sm font-semibold text-foreground'
                : 'min-h-[34px] flex-1 cursor-pointer rounded-[calc(var(--radius,12px)-5px)] border border-transparent bg-transparent px-2.5 py-1.5 text-sm font-semibold text-muted-foreground'
            }
            aria-pressed={kind === item}
            onClick={() => setKind(item)}
          >
            {item === 'bug' ? 'Bug' : 'Feedback'}
          </Button>
        ))}
      </div>
      <TextArea
        className="box-border min-h-28 w-full rounded-[calc(var(--radius,12px)-2px)] border border-input bg-background px-3 py-2.5 font-sans text-[15px] leading-[21px] text-foreground placeholder:text-muted-foreground"
        rows={5}
        maxLength={16_000}
        disabled={busy}
        value={message}
        onValueChange={setMessage}
        placeholder={kind === 'bug' ? 'What happened and how can we reproduce it?' : 'Share your idea or feedback…'}
        aria-label="Description"
      />
      <div className="flex flex-row flex-wrap items-center gap-2">
        <Button className={FEEDBACK_BTN} disabled={busy || files.length >= MAX_FILES} onClick={() => void attach()}>
          Attach files ({files.length}/{MAX_FILES})
        </Button>
        {files.map((file) => (
          <div
            key={file.id}
            className="flex flex-row items-center gap-1.5 rounded-[calc(var(--radius,12px)-3px)] border border-border bg-muted py-1 pr-2 pl-2.5 text-[13px]"
          >
            <span>{file.name}</span>
            <Button
              className="min-h-6 min-w-6 cursor-pointer border-0 bg-transparent p-0 text-inherit"
              aria-label={`Remove ${file.name}`}
              disabled={busy}
              onClick={() => setFiles((p) => p.filter((x) => x.id !== file.id))}
            >
              ×
            </Button>
          </div>
        ))}
      </div>
      <p className="m-0 text-xs leading-[17px] text-muted-foreground">
        Route and platform are included automatically; secrets are scrubbed.
      </p>
      {error ? (
        <p className="m-0 text-[13px] text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-row items-center justify-end gap-2">
        <Button className={FEEDBACK_BTN} disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button className={FEEDBACK_PRIMARY} disabled={!canSubmit} onClick={() => void submit()}>
          {busy ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </div>
  )
}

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
      <Dialog.Viewport
        className="auth-overlay data-[open]:not-[[open]]:block data-[open]:not-[[open]]:z-[2]"
        aria-label="Report a bug or feedback"
      >
        <Dialog.Backdrop className="bg-[light-dark(rgba(16,26,50,0.38),rgba(1,7,22,0.67))]" />
        <Dialog.Popup className="relative box-border w-[min(364px,calc(100%-20px-env(safe-area-inset-left)-env(safe-area-inset-right)))] max-w-none max-h-[calc(100%-20px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] overflow-auto overscroll-contain rounded-[calc(var(--radius,12px)+2px)] border border-border bg-card p-[21px] font-sans text-card-foreground shadow-[0_16px_64px_rgba(5,11,26,0.14)] outline-none wrap-anywhere [margin:env(safe-area-inset-top)_env(safe-area-inset-right)_env(safe-area-inset-bottom)_env(safe-area-inset-left)]">
          {open ? <FeedbackForm api={api} onClose={() => onOpenChange(false)} /> : null}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}

export function FeedbackButton({
  api,
  className = 'min-h-[44px] cursor-pointer rounded-lg border-0 bg-transparent px-[15px] font-sans text-[15px] font-medium text-inherit hover:opacity-80',
  label = 'Feedback',
}: {
  api: FeedbackApi
  className?: string
  label?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={className} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open ? <FeedbackDialog api={api} open={open} onOpenChange={setOpen} /> : null}
    </>
  )
}
