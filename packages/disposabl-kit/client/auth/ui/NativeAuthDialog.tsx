import { useState, type ReactNode } from 'react'
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Sheet, SheetContent, SheetHeader, SheetTitle } from '../../ui'
import { CancelAction, useDialogClose, type AuthApi, type Mode } from '../client'
import { useExternalLegal, useMobileSocialAuth, type ProvidersConfig } from '../hooks'
import { AccountPanel, ConnectedAuthForm, DesktopSignInPanel } from './AuthForm'

function MobileLegalAgreement({ site }: { site?: string }) {
  const legal = useExternalLegal(site)
  return (
    <div className="flex flex-col items-center gap-1 pt-1 text-center text-xs text-muted-foreground">
      {legal.error && <span role="alert" className="text-destructive">{legal.error}</span>}
      <span>By continuing, you agree to our</span>
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <Button variant="link" size="sm" className="min-h-11 px-1.5 text-xs" disabled={!legal.canOpen} onClick={legal.openPrivacy}>Privacy Policy</Button>
        <span>and</span>
        <Button variant="link" size="sm" className="min-h-11 px-1.5 text-xs" disabled={!legal.canOpen} onClick={legal.openTerms}>Terms of Use</Button>
      </div>
    </div>
  )
}

function MobileAuthBody({ api, loading, providers, site }: { api: AuthApi; loading: boolean; providers?: ProvidersConfig; site?: string }) {
  const [mode, setMode] = useState<Mode>('sign-in')
  const social = useMobileSocialAuth(api, providers)
  return (
    <ConnectedAuthForm
      api={api}
      mode={mode}
      onMode={setMode}
      waiting={loading || providers === undefined}
      unavailable={providers?.enabled === false ? 'Sign-in is unavailable.' : undefined}
      social={social}
      footer={<MobileLegalAgreement site={site} />}
    />
  )
}

export type NativeAuthDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  api: AuthApi
  appName: string
  logo?: ReactNode
  isMobile: boolean
  signedIn: boolean
  loading: boolean
  providers?: ProvidersConfig
  site?: string
  scheme?: 'light' | 'dark'
  payments?: ReactNode
}

export function NativeAuthDialog({ open, onOpenChange, api, appName, logo, isMobile, signedIn, loading, providers, site, scheme, payments }: NativeAuthDialogProps) {
  const { action, dismiss } = useDialogClose(() => onOpenChange(false))
  const title = signedIn && !loading ? 'Your account' : isMobile ? `Continue to ${appName}` : `Sign in to ${appName}`
  const handleOpenChange = (next: boolean) => { if (next) onOpenChange(true); else dismiss() }

  const body = open ? (
    <CancelAction.Provider value={action}>
      <div className="flex flex-col gap-4">
        {logo && <div className="flex justify-center">{logo}</div>}
        {signedIn && !loading ? (
          <AccountPanel api={api} desktop={!isMobile} payments={payments} onSignedOut={() => onOpenChange(false)} />
        ) : isMobile ? (
          <MobileAuthBody api={api} loading={loading} providers={providers} site={site} />
        ) : (
          <DesktopSignInPanel api={api} loading={loading} config={providers} />
        )}
      </div>
    </CancelAction.Provider>
  ) : null

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={handleOpenChange}>
        <SheetContent className={scheme === 'dark' ? 'scheme-dark' : scheme === 'light' ? 'scheme-light' : ''}>
          <SheetHeader className="items-center pr-0 text-center"><SheetTitle>{title}</SheetTitle></SheetHeader>
          {body}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} presentation="adaptive">
      <DialogContent>
        <DialogHeader className="items-center pr-0 text-center"><DialogTitle>{title}</DialogTitle></DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  )
}
