import { CancelAction, useDialogClose, type AuthApi, type Mode } from '@disposabl/kit/client/auth'
import {
  useExternalLegal,
  useMobileSocialAuth,
  type ProvidersConfig,
} from '@disposabl/kit/client/auth/hooks'
import { useState } from 'react'
import { project } from '../../lib/features'
import { AppLogo } from '../AppLogo'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../ui/sheet'
import { AccountPanel, ConnectedAuthForm, DesktopSignInPanel } from './AuthForm'

function MobileLegalAgreement({ site }: { site?: string }) {
  const legal = useExternalLegal(site)
  return (
    <div className="flex flex-col items-center gap-1 pt-1 text-center text-xs text-muted-foreground">
      {legal.error && (
        <span role="alert" className="text-destructive">
          {legal.error}
        </span>
      )}
      <span>By continuing, you agree to our</span>
      <div className="flex items-center gap-1.5">
        <Button
          variant="link"
          size="sm"
          className="min-h-11 px-1.5 text-xs sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
          disabled={!legal.canOpen}
          onClick={legal.openPrivacy}
        >
          Privacy Policy
        </Button>
        <span>and</span>
        <Button
          variant="link"
          size="sm"
          className="min-h-11 px-1.5 text-xs sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
          disabled={!legal.canOpen}
          onClick={legal.openTerms}
        >
          Terms of Use
        </Button>
      </div>
    </div>
  )
}

function MobileAuthBody({
  api,
  loading,
  providers,
  site,
}: {
  api: AuthApi
  loading: boolean
  providers?: ProvidersConfig
  site?: string
}) {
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

export function NativeAuthDialog({
  open,
  onOpenChange,
  api,
  isMobile,
  signedIn,
  loading,
  providers,
  site,
  scheme,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  api: AuthApi
  isMobile: boolean
  signedIn: boolean
  loading: boolean
  providers?: ProvidersConfig
  site?: string
  scheme?: 'light' | 'dark'
}) {
  const { action, dismiss } = useDialogClose(() => onOpenChange(false))
  const title =
    signedIn && !loading
      ? 'Your account'
      : isMobile
        ? `Continue to ${project.name}`
        : `Sign in to ${project.name}`

  const body = open ? (
    <CancelAction.Provider value={action}>
      <div className="flex flex-col gap-4">
        <div className="flex justify-center">
          <AppLogo size={44} />
        </div>
        {signedIn && !loading ? (
          <AccountPanel api={api} desktop={!isMobile} onSignedOut={() => onOpenChange(false)} />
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
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (next) onOpenChange(true)
          else dismiss()
        }}
      >
        <SheetContent
          className={scheme === 'dark' ? 'scheme-dark' : scheme === 'light' ? 'scheme-light' : ''}
        >
          <SheetHeader className="items-center pr-0 text-center">
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          {body}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true)
        else dismiss()
      }}
      presentation="adaptive"
    >
      <DialogContent>
        <DialogHeader className="items-center pr-0 text-center">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  )
}
