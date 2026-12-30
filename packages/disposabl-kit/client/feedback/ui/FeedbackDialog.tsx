import { useFeedbackForm, type FeedbackApi } from "../index";
import {
  Badge,
  Button,
  canvasTriggerProps,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Textarea,
} from "../../ui";
import { AlertBanner } from "../../ui/_shared";

const SEGMENT_BTN = "flex-1 min-h-9 rounded-md border-0 px-3 text-xs font-medium shadow-none";

export function FeedbackForm({ api, onClose }: { api: FeedbackApi; onClose: () => void }) {
  const feedback = useFeedbackForm(api);
  if (feedback.reportId) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h3 className="m-0 text-lg font-semibold tracking-tight text-foreground">
            Thanks for reporting
          </h3>
          <p className="m-0 text-sm leading-relaxed text-muted-foreground" role="status">
            Your report has been queued and will be reviewed shortly.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Reference</span>
          <Badge variant="secondary" className="font-mono">
            {feedback.reportId}
          </Badge>
        </div>
        <div className="flex justify-end">
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div
        role="tablist"
        aria-label="Report type"
        className="flex w-full items-center gap-1 rounded-lg bg-muted p-1"
      >
        {(
          [
            ["bug", "Bug"],
            ["feedback", "Feedback"],
          ] as const
        ).map(([value, label]) => {
          const active = feedback.kind === value;
          return (
            <Button
              key={value}
              type="button"
              role="tab"
              aria-selected={active}
              variant="ghost"
              size="sm"
              {...canvasTriggerProps("tab")}
              onClick={() => feedback.setKind(value)}
              className={cn(
                SEGMENT_BTN,
                active
                  ? "bg-card text-foreground shadow-xs hover:bg-card"
                  : "bg-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </Button>
          );
        })}
      </div>
      <Textarea
        rows={5}
        maxLength={feedback.maxLength}
        disabled={feedback.busy}
        value={feedback.message}
        onValueChange={feedback.setMessage}
        placeholder={
          feedback.kind === "bug"
            ? "What happened and how can we reproduce it?"
            : "Share your idea or feedback…"
        }
        aria-label="Description"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={feedback.busy || feedback.files.length >= feedback.maxFiles}
          onClick={() => void feedback.attach()}
        >
          Attach files ({feedback.files.length}/{feedback.maxFiles})
        </Button>
        {feedback.files.map((file) => (
          <Badge key={file.id} variant="secondary" className="gap-0.5 py-0 pr-0 pl-3">
            <span className="max-w-40 truncate">{file.name}</span>
            <button
              type="button"
              aria-label={`Remove ${file.name}`}
              disabled={feedback.busy}
              onClick={() => feedback.removeFile(file.id)}
              className="grid h-11 w-11 cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 text-sm text-muted-foreground hover:text-foreground"
            >
              ×
            </button>
          </Badge>
        ))}
      </div>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
        Current route and platform are included automatically; secrets are scrubbed.
      </p>
      {feedback.error && <AlertBanner>{feedback.error}</AlertBanner>}
      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" disabled={feedback.busy} onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!feedback.canSubmit} onClick={() => void feedback.submit()}>
          {feedback.busy ? "Sending…" : "Send"}
        </Button>
      </div>
    </div>
  );
}

export function FeedbackDialog({
  api,
  open,
  onOpenChange,
}: {
  api: FeedbackApi;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} presentation="adaptive">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Report a bug or feedback</DialogTitle>
          <DialogDescription>
            Help improve the app by sharing issues, screenshots, or ideas.
          </DialogDescription>
        </DialogHeader>
        {open ? <FeedbackForm api={api} onClose={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}
