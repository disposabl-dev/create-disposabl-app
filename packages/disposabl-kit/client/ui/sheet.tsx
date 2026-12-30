import { Sheet as OneSheet } from "one/ui";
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

export const Sheet = OneSheet.Root;
export function SheetTrigger(props: ComponentProps<typeof OneSheet.Trigger>) {
  return <OneSheet.Trigger {...canvasTriggerProps("sheet")} {...props} />;
}
export const SheetClose = OneSheet.Close;

export type SheetContentProps = ComponentProps<typeof OneSheet.Popup> & {
  showCloseButton?: boolean;
  showHandle?: boolean;
  keepMounted?: boolean;
};

export function SheetContent({
  className,
  children,
  showCloseButton = true,
  showHandle = true,
  keepMounted,
  ...props
}: SheetContentProps) {
  return (
    <OneSheet.Viewport
      keepMounted={keepMounted}
      className="fixed inset-0 z-50 flex items-end justify-center"
    >
      <OneSheet.Backdrop className={OVERLAY_BACKDROP} />
      <OneSheet.Popup
        className={partClassName(
          "relative z-10 flex max-h-[92dvh] w-full max-w-2xl flex-col gap-4 overflow-auto overscroll-contain rounded-t-xl border-x border-t border-border bg-card px-6 pt-3 pb-[calc(24px+env(safe-area-inset-bottom,0px))] text-card-foreground shadow-2xl outline-none transition-[opacity,translate,transform] duration-200 ease-out starting:translate-y-6 starting:opacity-0 data-[closed]:translate-y-6 data-[closed]:opacity-0 motion-reduce:transition-none",
          className,
        )}
        {...props}
      >
        {showHandle && (
          <div
            className="mx-auto mb-1 h-1.5 w-10 shrink-0 rounded-full bg-border"
            aria-hidden="true"
          />
        )}
        {showCloseButton && <OverlayCloseButton as={OneSheet.Close} />}
        {children}
      </OneSheet.Popup>
    </OneSheet.Viewport>
  );
}

export const SheetHeader = ({ className, ...props }: HostProps<"div">) => (
  <div className={cn("flex flex-col gap-1.5 pr-8 text-left", className)} {...props} />
);
export const SheetFooter = ({ className, ...props }: HostProps<"div">) => (
  <div
    className={cn("mt-auto flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
    {...props}
  />
);
export const SheetTitle = ({ className, ...props }: ComponentProps<typeof OneSheet.Title>) => (
  <OneSheet.Title className={partClassName(OVERLAY_TITLE, className)} {...props} />
);
export const SheetDescription = ({
  className,
  ...props
}: ComponentProps<typeof OneSheet.Description>) => (
  <OneSheet.Description className={partClassName(OVERLAY_DESC, className)} {...props} />
);
