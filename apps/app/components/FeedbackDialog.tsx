import { useFeedbackForm, type FeedbackApi } from '@disposabl/kit/client/feedback'
import { useT } from '../lib/i18n'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog'
import { Textarea } from './ui/textarea'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'

export function FeedbackForm({ api, onClose }: { api: FeedbackApi; onClose: () => void }) {
  const t = useT()
  const feedback = useFeedbackForm(api)

  if (feedback.reportId) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h3 className="m-0 text-lg font-semibold tracking-tight text-foreground">
            {t('feedback.thanksTitle')}
          </h3>
          <p className="m-0 text-sm leading-relaxed text-muted-foreground" role="status">
            {t('feedback.thanksBody')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{t('feedback.reference')}</span>
          <Badge variant="secondary" className="font-mono">
            {feedback.reportId}
          </Badge>
        </div>
        <div className="flex justify-end">
          <Button onClick={onClose}>{t('feedback.done')}</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ToggleGroup
        value={[feedback.kind]}
        onValueChange={(next) => {
          const picked = next[0]
          if (picked === 'bug' || picked === 'feedback') feedback.setKind(picked)
        }}
        className="w-full"
        aria-label={t('feedback.reportType')}
      >
        <ToggleGroupItem
          value="bug"
          size="sm"
          className="flex-1 data-[pressed]:bg-card data-[pressed]:text-foreground data-[pressed]:shadow-xs"
        >
          {t('feedback.kind.bug')}
        </ToggleGroupItem>
        <ToggleGroupItem
          value="feedback"
          size="sm"
          className="flex-1 data-[pressed]:bg-card data-[pressed]:text-foreground data-[pressed]:shadow-xs"
        >
          {t('feedback.kind.feedback')}
        </ToggleGroupItem>
      </ToggleGroup>

      <Textarea
        rows={5}
        maxLength={feedback.maxLength}
        disabled={feedback.busy}
        value={feedback.message}
        onValueChange={feedback.setMessage}
        placeholder={
          feedback.kind === 'bug'
            ? t('feedback.placeholder.bug')
            : t('feedback.placeholder.feedback')
        }
        aria-label={t('feedback.descriptionLabel')}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={feedback.busy || feedback.files.length >= feedback.maxFiles}
          onClick={() => void feedback.attach()}
        >
          {t('feedback.attachFiles', { count: feedback.files.length, max: feedback.maxFiles })}
        </Button>
        {feedback.files.map((file) => (
          <Badge key={file.id} variant="secondary" className="gap-1.5 py-1 pe-1.5 ps-2.5">
            <span className="max-w-40 truncate">{file.name}</span>
            <button
              type="button"
              aria-label={t('feedback.removeFile', { name: file.name })}
              disabled={feedback.busy}
              onClick={() => feedback.removeFile(file.id)}
              className="grid h-4 w-4 cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 text-xs text-muted-foreground hover:text-foreground"
            >
              ×
            </button>
          </Badge>
        ))}
      </div>

      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
        {t('feedback.privacyNote')}
      </p>

      {feedback.error && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {feedback.error}
        </p>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" disabled={feedback.busy} onClick={onClose}>
          {t('feedback.cancel')}
        </Button>
        <Button disabled={!feedback.canSubmit} onClick={() => void feedback.submit()}>
          {feedback.busy ? t('feedback.sending') : t('feedback.send')}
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
  const t = useT()
  return (
    <Dialog open={open} onOpenChange={onOpenChange} presentation="adaptive">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('feedback.title')}</DialogTitle>
          <DialogDescription>{t('feedback.description')}</DialogDescription>
        </DialogHeader>
        {open ? <FeedbackForm api={api} onClose={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}
