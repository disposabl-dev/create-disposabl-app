import { Tabs as OneTabs } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export function Tabs({ className, ...props }: ComponentProps<typeof OneTabs.Root>) {
  return (
    <OneTabs.Root
      className={partClassName(
        'flex flex-col gap-3 data-[orientation=vertical]:flex-row',
        className,
      )}
      {...props}
    />
  )
}

export function TabsList({ className, ...props }: ComponentProps<typeof OneTabs.List>) {
  return (
    <OneTabs.List
      className={partClassName(
        'relative inline-flex w-fit items-center gap-1 rounded-lg bg-muted p-1 text-muted-foreground data-[orientation=vertical]:flex-col',
        className,
      )}
      {...props}
    />
  )
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof OneTabs.Tab>) {
  return (
    <OneTabs.Tab
      className={partClassName(
        'relative z-10 inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border-0 bg-transparent px-3 py-1.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none select-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[active]:bg-card data-[active]:text-foreground data-[active]:shadow-xs',
        className,
      )}
      {...props}
    />
  )
}

export function TabsIndicator({ className, ...props }: ComponentProps<typeof OneTabs.Indicator>) {
  return (
    <OneTabs.Indicator
      className={partClassName('rounded-md bg-card shadow-xs transition-all', className)}
      {...props}
    />
  )
}

export function TabsContent({ className, ...props }: ComponentProps<typeof OneTabs.Panel>) {
  return (
    <OneTabs.Panel
      className={partClassName(
        'outline-none focus-visible:outline-2 focus-visible:outline-ring',
        className,
      )}
      {...props}
    />
  )
}
