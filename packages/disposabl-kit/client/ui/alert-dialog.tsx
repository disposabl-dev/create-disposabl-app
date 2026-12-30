import { AlertDialog as OneAlertDialog } from "one/ui";
import type { ComponentProps } from "react";
import { buttonVariants } from "./button";
import {
  canvasTriggerProps,
  cn,
  OVERLAY_BACKDROP,
  OVERLAY_DESC,
  OVERLAY_TITLE,
  partClassName,
  type HostProps,
} from "./utils";

export const AlertDialog = OneAlertDialog.Root;

export function AlertDialogTrigger(props: ComponentProps<typeof OneAlertDialog.Trigger>) {
  return <OneAlertDialog.Trigger {...canvasTriggerProps("dialog")} {...props} />;
}

export function AlertDialogContent({
  className,
  children,
  ...props
}: ComponentProps<typeof OneAlertDialog.Popup>) {
  return (
    <OneAlertDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <OneAlertDialog.Backdrop className={OVERLAY_BACKDROP} />
      <OneAlertDialog.Popup
        className={partClassName(
          "relative z-10 flex w-[min(420px,100%)] flex-col gap-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.97] starting:opacity-0 data-[closed]:scale-[0.97] data-[closed]:opacity-0 motion-reduce:transition-none",
          className,
        )}
        {...props}
      >
        {children}
      </OneAlertDialog.Popup>
    </OneAlertDialog.Viewport>
  );
}

export const AlertDialogHeader = ({ className, ...props }: HostProps<"div">) => (
  <div className={cn("flex flex-col gap-1.5 text-left", className)} {...props} />
);

export const AlertDialogFooter = ({ className, ...props }: HostProps<"div">) => (
  <div
    className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
    {...props}
  />
);

export const AlertDialogTitle = ({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Title>) => (
  <OneAlertDialog.Title className={partClassName(OVERLAY_TITLE, className)} {...props} />
);

export const AlertDialogDescription = ({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Description>) => (
  <OneAlertDialog.Description className={partClassName(OVERLAY_DESC, className)} {...props} />
);

export const AlertDialogAction = ({
  className,
  destructive,
  ...props
}: ComponentProps<typeof OneAlertDialog.Close>) => (
  <OneAlertDialog.Close
    destructive={destructive}
    className={partClassName(
      buttonVariants({ variant: destructive ? "destructive" : "default" }),
      className,
    )}
    {...props}
  />
);

export const AlertDialogCancel = ({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Close>) => (
  <OneAlertDialog.Close
    cancel
    className={partClassName(buttonVariants({ variant: "outline" }), className)}
    {...props}
  />
);
