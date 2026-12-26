import { Slot } from 'one'

export type RootShellProps = {
  lang?: string
  dir?: 'ltr' | 'rtl'
}

export function RootShell(_props: RootShellProps) {
  return <Slot />
}
