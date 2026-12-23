import { Tooltip as OneTooltip } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export const TooltipProvider = OneTooltip.Provider
export const Tooltip = OneTooltip.Root
export const TooltipTrigger = OneTooltip.Trigger
export const TooltipViewport = OneTooltip.Viewport
export const createTooltipHandle = OneTooltip.createHandle

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof OneTooltip.Popup>) {
  return (
    <OneTooltip.Popup
      sideOffset={sideOffset}
      className={partClassName(
        'z-50 max-w-xs rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground shadow-md outline-none',
        className,
      )}
      {...props}
    />
  )
}

export function TooltipArrow({ className, ...props }: ComponentProps<typeof OneTooltip.Arrow>) {
  return <OneTooltip.Arrow className={partClassName('text-primary', className)} {...props} />
}
