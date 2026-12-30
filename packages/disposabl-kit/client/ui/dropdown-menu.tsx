import { Menu as OneMenu } from "one/ui";
import type { ComponentProps } from "react";
import { canvasTriggerProps, partClassName } from "./utils";

export const DropdownMenu = OneMenu.Root;
export function DropdownMenuTrigger(props: ComponentProps<typeof OneMenu.Trigger>) {
  return <OneMenu.Trigger {...canvasTriggerProps("menu")} {...props} />;
}
export const DropdownMenuGroup = OneMenu.Group;
export const DropdownMenuRadioGroup = OneMenu.RadioGroup;
export const DropdownMenuSub = OneMenu.SubmenuRoot;

const ITEM_BASE =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground sm:min-h-9";

export const DropdownMenuContent = ({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof OneMenu.Popup>) => (
  <OneMenu.Popup
    sideOffset={sideOffset}
    className={partClassName(
      "z-50 min-w-44 origin-top rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.96] starting:opacity-0 data-[closed]:scale-[0.96] data-[closed]:opacity-0 data-[closed]:duration-[120ms] data-[side=bottom]:origin-top data-[side=bottom]:data-[align=end]:origin-top-right data-[side=bottom]:data-[align=start]:origin-top-left data-[side=inline-end]:origin-left data-[side=inline-start]:origin-right data-[side=top]:origin-bottom data-[side=top]:data-[align=end]:origin-bottom-right data-[side=top]:data-[align=start]:origin-bottom-left motion-reduce:transition-none",
      className,
    )}
    {...props}
  />
);
export const DropdownMenuLabel = ({
  className,
  ...props
}: ComponentProps<typeof OneMenu.GroupLabel>) => (
  <OneMenu.GroupLabel
    className={partClassName("px-2.5 py-1.5 text-xs font-medium text-muted-foreground", className)}
    {...props}
  />
);
export const DropdownMenuItem = ({ className, ...props }: ComponentProps<typeof OneMenu.Item>) => (
  <OneMenu.Item
    className={partClassName(
      `${ITEM_BASE} data-[destructive]:text-destructive data-[highlighted]:data-[destructive]:text-destructive`,
      className,
    )}
    {...props}
  />
);
export const DropdownMenuItemIcon = ({
  className,
  ...props
}: ComponentProps<typeof OneMenu.ItemIcon>) => (
  <OneMenu.ItemIcon
    className={partClassName(
      "flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground",
      className,
    )}
    {...props}
  />
);
export const DropdownMenuItemSubtitle = ({
  className,
  ...props
}: ComponentProps<typeof OneMenu.ItemSubtitle>) => (
  <OneMenu.ItemSubtitle
    className={partClassName("block text-xs font-normal text-muted-foreground", className)}
    {...props}
  />
);
export const DropdownMenuCheckboxItem = ({
  className,
  children,
  ...props
}: ComponentProps<typeof OneMenu.CheckboxItem>) => (
  <OneMenu.CheckboxItem
    className={partClassName(`${ITEM_BASE} justify-between`, className)}
    {...props}
  >
    <span className="truncate">{children}</span>
    <OneMenu.CheckboxItemIndicator className="flex shrink-0 items-center text-foreground">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path
          d="M3 7.2 5.7 9.9 11 4.2"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </OneMenu.CheckboxItemIndicator>
  </OneMenu.CheckboxItem>
);
export const DropdownMenuRadioItem = ({
  className,
  children,
  ...props
}: ComponentProps<typeof OneMenu.RadioItem>) => (
  <OneMenu.RadioItem
    className={partClassName(`${ITEM_BASE} justify-between`, className)}
    {...props}
  >
    <span className="truncate">{children}</span>
    <OneMenu.RadioItemIndicator className="flex shrink-0 items-center">
      <span className="h-2 w-2 rounded-full bg-foreground" />
    </OneMenu.RadioItemIndicator>
  </OneMenu.RadioItem>
);
export const DropdownMenuSubTrigger = ({
  className,
  children,
  ...props
}: ComponentProps<typeof OneMenu.SubmenuTrigger>) => (
  <OneMenu.SubmenuTrigger
    className={partClassName(`${ITEM_BASE} justify-between`, className)}
    {...props}
  >
    <span className="truncate">{children}</span>
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M5.25 3.5 8.75 7l-3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </OneMenu.SubmenuTrigger>
);
export const DropdownMenuSeparator = ({
  className,
  ...props
}: ComponentProps<typeof OneMenu.Separator>) => (
  <OneMenu.Separator className={partClassName("my-1 h-px bg-border", className)} {...props} />
);
export const DropdownMenuArrow = ({
  className,
  ...props
}: ComponentProps<typeof OneMenu.Arrow>) => (
  <OneMenu.Arrow className={partClassName("text-popover", className)} {...props} />
);
