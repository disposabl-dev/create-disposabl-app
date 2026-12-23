import { ContextMenu as OneContextMenu } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export const ContextMenu = OneContextMenu.Root
export const ContextMenuTrigger = OneContextMenu.Trigger
export const ContextMenuGroup = OneContextMenu.Group
export const ContextMenuRadioGroup = OneContextMenu.RadioGroup
export const ContextMenuSub = OneContextMenu.SubmenuRoot

export function ContextMenuContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof OneContextMenu.Popup>) {
  return (
    <OneContextMenu.Popup
      sideOffset={sideOffset}
      className={partClassName(
        'z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none',
        className,
      )}
      {...props}
    />
  )
}

export function ContextMenuLabel({
  className,
  ...props
}: ComponentProps<typeof OneContextMenu.GroupLabel>) {
  return (
    <OneContextMenu.GroupLabel
      className={partClassName(
        'px-2.5 py-1.5 text-xs font-medium text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function ContextMenuItem({
  className,
  ...props
}: ComponentProps<typeof OneContextMenu.Item>) {
  return (
    <OneContextMenu.Item
      className={partClassName(
        'flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[destructive]:text-destructive data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[highlighted]:data-[destructive]:text-destructive',
        className,
      )}
      {...props}
    />
  )
}

export function ContextMenuItemIcon({
  className,
  ...props
}: ComponentProps<typeof OneContextMenu.ItemIcon>) {
  return (
    <OneContextMenu.ItemIcon
      className={partClassName(
        'flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function ContextMenuItemSubtitle({
  className,
  ...props
}: ComponentProps<typeof OneContextMenu.ItemSubtitle>) {
  return (
    <OneContextMenu.ItemSubtitle
      className={partClassName('block text-xs font-normal text-muted-foreground', className)}
      {...props}
    />
  )
}

export function ContextMenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentProps<typeof OneContextMenu.CheckboxItem>) {
  return (
    <OneContextMenu.CheckboxItem
      className={partClassName(
        'flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <OneContextMenu.CheckboxItemIndicator className="flex shrink-0 items-center text-foreground">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path
            d="M3 7.2 5.7 9.9 11 4.2"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </OneContextMenu.CheckboxItemIndicator>
    </OneContextMenu.CheckboxItem>
  )
}

export function ContextMenuRadioItem({
  className,
  children,
  ...props
}: ComponentProps<typeof OneContextMenu.RadioItem>) {
  return (
    <OneContextMenu.RadioItem
      className={partClassName(
        'flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <OneContextMenu.RadioItemIndicator className="flex shrink-0 items-center">
        <span className="h-2 w-2 rounded-full bg-foreground" />
      </OneContextMenu.RadioItemIndicator>
    </OneContextMenu.RadioItem>
  )
}

export function ContextMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof OneContextMenu.SubmenuTrigger>) {
  return (
    <OneContextMenu.SubmenuTrigger
      className={partClassName(
        'flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
        className,
      )}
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
    </OneContextMenu.SubmenuTrigger>
  )
}

export function ContextMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof OneContextMenu.Separator>) {
  return (
    <OneContextMenu.Separator
      className={partClassName('my-1 h-px bg-border', className)}
      {...props}
    />
  )
}

export function ContextMenuArrow({
  className,
  ...props
}: ComponentProps<typeof OneContextMenu.Arrow>) {
  return <OneContextMenu.Arrow className={partClassName('text-popover', className)} {...props} />
}
