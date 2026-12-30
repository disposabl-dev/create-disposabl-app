import { Dialog as OneDialog } from "one/ui";
import type { ComponentProps } from "react";
import { OverlayCloseButton } from "./_shared";
import {
  canvasTriggerProps,
  cn,
  OVERLAY_BACKDROP,
  OVERLAY_DESC,
  OVERLAY_TITLE,
  partClassName,
  type HostProps,
} from "./utils";

export const Dialog = OneDialog.Root;
export function DialogTrigger(props: ComponentProps<typeof OneDialog.Trigger>) {
  return <OneDialog.Trigger {...canvasTriggerProps("dialog")} {...props} />;
}
export const DialogViewport = OneDialog.Viewport;
export const DialogBackdrop = OneDialog.Backdrop;
export const DialogClose = OneDialog.Close;
export const useDialogPresentation = OneDialog.useDialogPresentation;
export const useDialogScrollIntoView = OneDialog.useDialogScrollIntoView;

export type DialogContentProps = ComponentProps<typeof OneDialog.Popup> & {
  showCloseButton?: boolean;
  keepMounted?: boolean;
};

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  keepMounted,
  ...props
}: DialogContentProps) {
  return (
    <OneDialog.Viewport
      keepMounted={keepMounted}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 data-[presentation=cover]:p-0 data-[presentation=sheet]:items-end data-[presentation=sheet]:p-0"
    >
      <OneDialog.Backdrop className={OVERLAY_BACKDROP} />
      <OneDialog.Popup
        className={partClassName(
          "relative z-10 flex max-h-[calc(100dvh-2rem)] w-[min(460px,100%)] flex-col gap-4 overflow-auto overscroll-contain rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl outline-none transition-[opacity,scale,translate,transform] duration-150 ease-out starting:scale-[0.97] starting:opacity-0 data-[closed]:scale-[0.97] data-[closed]:opacity-0 data-[presentation=cover]:h-dvh data-[presentation=cover]:max-h-dvh data-[presentation=cover]:w-full data-[presentation=cover]:rounded-none data-[presentation=cover]:border-0 data-[presentation=cover]:starting:scale-100 data-[presentation=cover]:data-[closed]:scale-100 data-[presentation=sheet]:w-full data-[presentation=sheet]:rounded-t-xl data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:pb-[calc(24px+env(safe-area-inset-bottom,0px))] data-[presentation=sheet]:duration-200 data-[presentation=sheet]:starting:translate-y-4 data-[presentation=sheet]:starting:scale-100 data-[presentation=sheet]:data-[closed]:translate-y-4 data-[presentation=sheet]:data-[closed]:scale-100 motion-reduce:transition-none",
          className,
        )}
        {...props}
      >
        {showCloseButton && <OverlayCloseButton as={OneDialog.Close} />}
        {children}
      </OneDialog.Popup>
    </OneDialog.Viewport>
  );
}

export const DialogHeader = ({ className, ...props }: HostProps<"div">) => (
  <div className={cn("flex flex-col gap-1.5 pr-8 text-left", className)} {...props} />
);
export const DialogFooter = ({ className, ...props }: HostProps<"div">) => (
  <div
    className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
    {...props}
  />
);
export const DialogTitle = ({ className, ...props }: ComponentProps<typeof OneDialog.Title>) => (
  <OneDialog.Title className={partClassName(OVERLAY_TITLE, className)} {...props} />
);
export const DialogDescription = ({
  className,
  ...props
}: ComponentProps<typeof OneDialog.Description>) => (
  <OneDialog.Description className={partClassName(OVERLAY_DESC, className)} {...props} />
);
