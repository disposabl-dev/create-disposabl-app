import { AlertDialog as OneAlertDialog } from "one/ui";
import { Children, isValidElement, type ComponentProps, type ReactNode } from "react";
import { Button, buttonVariants } from "./button";
import {
  canvasTriggerProps,
  cn,
  OVERLAY_BACKDROP,
  OVERLAY_DESC,
  OVERLAY_TITLE,
  partClassName,
  type HostProps,
} from "./utils";

const IS_NATIVE_ALERT =
  process.env.ONE_PLATFORM === "ios" || process.env.ONE_PLATFORM === "android";
export function AlertDialogTrigger(props: ComponentProps<typeof OneAlertDialog.Trigger>) {
  return <OneAlertDialog.Trigger {...canvasTriggerProps("dialog")} {...props} />;
}

type NativeAlertAction = {
  key: string;
  cancel?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onClick?: ComponentProps<typeof OneAlertDialog.Close>["onClick"];
  children: ReactNode;
};

function collectText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? collectText(node.props.children) : "";
}

export function extractNativeAlertParts(children: ReactNode): {
  title: string | null;
  description: string | null;
  actions: NativeAlertAction[];
} {
  const titles: string[] = [];
  const descriptions: string[] = [];
  const actions: NativeAlertAction[] = [];

  const walk = (node: ReactNode, prefix: string) => {
    Children.forEach(node, (child, index) => {
      if (!isValidElement<Record<string, unknown>>(child)) return;
      const key = `${prefix}-${child.key ?? index}`;
      const props = child.props;
      if (child.type === AlertDialogTitle || child.type === OneAlertDialog.Title) {
        const text = collectText(props.children as ReactNode).trim();
        if (text) titles.push(text);
      } else if (
        child.type === AlertDialogDescription ||
        child.type === OneAlertDialog.Description ||
        props.role === "alert"
      ) {
        const text = collectText(props.children as ReactNode).trim();
        if (text) descriptions.push(text);
      } else if (child.type === AlertDialogCancel) {
        actions.push({
          key,
          cancel: true,
          disabled: Boolean(props.disabled),
          onClick: props.onClick as NativeAlertAction["onClick"],
          children: props.children as ReactNode,
        });
      } else if (child.type === AlertDialogAction || child.type === OneAlertDialog.Close) {
        actions.push({
          key,
          cancel: Boolean(props.cancel),
          destructive: Boolean(props.destructive),
          disabled: Boolean(props.disabled),
          onClick: props.onClick as NativeAlertAction["onClick"],
          children: props.children as ReactNode,
        });
      } else if (child.type === Button || child.type === "button") {
        actions.push({
          key,
          destructive: props.variant === "destructive",
          disabled: Boolean(props.disabled),
          onClick: props.onClick as NativeAlertAction["onClick"],
          children: props.children as ReactNode,
        });
      } else if (props.children !== undefined) {
        walk(props.children as ReactNode, key);
      }
    });
  };

  walk(children, "a");
  return {
    title: titles.length > 0 ? titles.join(" ") : null,
    description: descriptions.length > 0 ? descriptions.join("\n\n") : null,
    actions,
  };
}

function buildNativePopup(
  { children, ...rest }: ComponentProps<typeof OneAlertDialog.Popup>,
  key?: string | number | null,
) {
  const { title, description, actions } = extractNativeAlertParts(children);
  return (
    <OneAlertDialog.Popup key={key ?? undefined} {...rest}>
      {title ? <OneAlertDialog.Title>{title}</OneAlertDialog.Title> : null}
      {description ? <OneAlertDialog.Description>{description}</OneAlertDialog.Description> : null}
      {actions.length > 0 ? (
        actions.map((a) => (
          <OneAlertDialog.Close
            key={a.key}
            cancel={a.cancel || undefined}
            destructive={a.destructive || undefined}
            disabled={a.disabled || undefined}
            onClick={a.onClick}
          >
            {a.children}
          </OneAlertDialog.Close>
        ))
      ) : (
        <OneAlertDialog.Close cancel>OK</OneAlertDialog.Close>
      )}
    </OneAlertDialog.Popup>
  );
}

export function AlertDialog({ children, ...props }: ComponentProps<typeof OneAlertDialog.Root>) {
  if (!IS_NATIVE_ALERT) return <OneAlertDialog.Root {...props}>{children}</OneAlertDialog.Root>;
  const normalized = Children.map(children, (child) =>
    isValidElement<ComponentProps<typeof OneAlertDialog.Popup>>(child) &&
    (child.type === AlertDialogContent || child.type === OneAlertDialog.Popup)
      ? buildNativePopup(child.props, child.key)
      : child,
  );
  return <OneAlertDialog.Root {...props}>{normalized}</OneAlertDialog.Root>;
}

export function AlertDialogContent({
  className,
  children,
  ...props
}: ComponentProps<typeof OneAlertDialog.Popup>) {
  if (IS_NATIVE_ALERT) return buildNativePopup({ className, children, ...props });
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
