import type { ReactNode } from 'react'
import project from '../../../disposabl.json'
import { useI18n } from '../lib/i18n'
import { AppLogo } from './AppLogo'

export type HomeProps = {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  signedIn?: boolean
  userLabel?: string
  scheme?: 'light' | 'dark'
}

export default function Home({ actions }: HomeProps) {
  const { tRich } = useI18n()

  return (
    <main className="box-border flex min-h-screen w-full flex-col items-center justify-center bg-background pt-[calc(24px+env(safe-area-inset-top,0px))] pr-[calc(20px+env(safe-area-inset-right,0px))] pb-[calc(24px+env(safe-area-inset-bottom,0px))] pl-[calc(20px+env(safe-area-inset-left,0px))] font-sans text-foreground">
      <AppLogo size={72} />
      <h1 className="mt-3 mb-1.5 text-center text-[42px] font-bold tracking-[-1.8px] wrap-anywhere">
        {project.name}
      </h1>
      <p className="mt-0 mb-7 text-center text-base text-muted-foreground">
        {tRich('home.editHint', {
          code: (text) => <code className="font-mono text-sm text-foreground">{text}</code>,
        })}
      </p>
      {actions}
    </main>
  )
}
