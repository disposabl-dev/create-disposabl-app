import { useMutation } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import { platform as onePlatform, usePathname } from 'one'
import { useState } from 'react'
import { pickFiles, type PickedFile } from './picker'

export { pickFiles, type PickedFile }

export const MAX_FEEDBACK_FILES = 5
export const MAX_FEEDBACK_MESSAGE_LENGTH = 16_000

export type FeedbackKind = 'bug' | 'feedback'

export type FeedbackApi = {
  uploadUrl: FunctionReference<
    'mutation',
    'public',
    Record<string, never>,
    { uploadUrl: string; maxBytes: number }
  >
  submit: FunctionReference<
    'mutation',
    'public',
    Record<string, unknown>,
    { accepted: true; reportId: string }
  >
}

export function useFeedbackForm(api: FeedbackApi) {
  const route = usePathname()
  const getUploadUrl = useMutation(api.uploadUrl)
  const submitReport = useMutation(api.submit)

  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<PickedFile[]>([])
  const [busy, setBusy] = useState(false)
  const [reportId, setReportId] = useState('')
  const [error, setError] = useState('')

  const trimmed = message.trim()
  const canSubmit = !busy && trimmed.length > 0 && trimmed.length <= MAX_FEEDBACK_MESSAGE_LENGTH

  async function attach() {
    if (busy || files.length >= MAX_FEEDBACK_FILES) return
    setError('')
    try {
      const picked = await pickFiles()
      setFiles((prev) =>
        [...prev, ...picked.filter((f) => !prev.some((p) => p.id === f.id))].slice(
          0,
          MAX_FEEDBACK_FILES,
        ),
      )
    } catch {
      setError('Couldn’t attach files.')
    }
  }

  function removeFile(id: string) {
    setFiles((prev) => prev.filter((item) => item.id !== id))
  }

  function reset() {
    setKind('bug')
    setMessage('')
    setFiles([])
    setBusy(false)
    setReportId('')
    setError('')
  }

  async function submit() {
    if (!canSubmit) return
    setBusy(true)
    setError('')
    try {
      const attachments = await Promise.all(
        files.slice(0, MAX_FEEDBACK_FILES).map(async (file) => {
          const [{ uploadUrl, maxBytes }, bytes] = await Promise.all([
            getUploadUrl({}),
            file.read(),
          ])
          if (!bytes.byteLength || bytes.byteLength > maxBytes) {
            throw new Error(`${file.name} exceeds 10 MB.`)
          }
          const up = await fetch(uploadUrl, {
            method: 'POST',
            headers: { 'Content-Type': file.type },
            body: bytes,
          })
          const json = up.ok
            ? ((await up.json().catch(() => null)) as { storageId?: string } | null)
            : null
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
      if (err instanceof ConvexError && typeof err.data === 'string') {
        setError(err.data)
      } else {
        setError(err instanceof Error && err.message ? err.message : 'Couldn’t send report.')
      }
    } finally {
      setBusy(false)
    }
  }

  return {
    kind,
    setKind,
    message,
    setMessage,
    files,
    attach,
    removeFile,
    busy,
    reportId,
    error,
    canSubmit,
    submit,
    reset,
    maxFiles: MAX_FEEDBACK_FILES,
    maxLength: MAX_FEEDBACK_MESSAGE_LENGTH,
  }
}
