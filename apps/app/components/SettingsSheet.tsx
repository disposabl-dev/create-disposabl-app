import type { AuthApi } from '@disposabl/kit/client/auth'
import {
  useAccount,
  useAppScheme,
  useAppVersion,
  useExternalLegal,
  usePurchases,
  type SchemeSetting,
} from '@disposabl/kit/client/auth/hooks'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { One } from 'one'
import { useState } from 'react'
import { FeedbackForm } from './FeedbackDialog'
import { Avatar, AvatarFallback } from './ui/avatar'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Card } from './ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { Separator } from './ui/separator'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet'

const APPEARANCE_LABELS: Record<SchemeSetting, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
}

function ProfileCard({
  api,
  signedIn,
  onOpen,
}: {
  api: AuthApi
  signedIn?: boolean
  onOpen: () => void
}) {
  const { account } = useAccount(api)
  const label = signedIn ? (account?.label ?? 'Account') : 'Sign in or create account'
  const initials = account?.label ? account.label.slice(0, 2).toUpperCase() : '?'

  return (
    <Card className="p-0">
      <Button
        variant="ghost"
        className="flex min-h-[72px] w-full items-center justify-between gap-3.5 rounded-xl px-4 py-3 text-left"
        onClick={onOpen}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Avatar>
            <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-semibold text-foreground">{label}</span>
            <span className="text-xs text-muted-foreground">
              {signedIn ? 'Manage your account' : 'Sync your data across devices'}
            </span>
          </div>
        </div>
        <span aria-hidden="true" className="text-base text-muted-foreground">
          ›
        </span>
      </Button>
    </Card>
  )
}

function PurchasesSection() {
  const purchases = usePurchases()
  if (!purchases.enabled) return null

  return (
    <Card className="gap-0 overflow-hidden p-0">
      <Button
        variant="ghost"
        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left"
        disabled={purchases.pending}
        onClick={() => void purchases.manageSubscriptions()}
      >
        <span className="text-sm font-medium text-foreground">Subscription</span>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">{purchases.plan}</Badge>
          <span aria-hidden="true" className="text-muted-foreground">
            ›
          </span>
        </div>
      </Button>
      <Separator />
      <Button
        variant="ghost"
        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left"
        disabled={purchases.pending}
        onClick={() => void purchases.restore()}
      >
        <span className="text-sm font-medium text-foreground">Restore purchases</span>
      </Button>
      {purchases.notice && (
        <>
          <Separator />
          <p role="status" className="m-0 px-4 py-2.5 text-xs text-muted-foreground">
            {purchases.notice}
          </p>
        </>
      )}
    </Card>
  )
}

function SignOutSection({ api, onDone }: { api: AuthApi; onDone: () => void }) {
  const { signOut, pending, error } = useAccount(api)
  return (
    <Button
      variant="outline"
      size="lg"
      className="w-full text-destructive hover:text-destructive"
      disabled={pending}
      onClick={() => void signOut(onDone)}
    >
      {error ? 'Retry sign out' : pending ? 'Signing out…' : 'Sign out'}
    </Button>
  )
}

export type SettingsSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  api?: AuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  onOpenLogin?: () => void
}

export function SettingsSheet({
  open,
  onOpenChange,
  api,
  feedback,
  site,
  signedIn,
  onOpenLogin,
}: SettingsSheetProps) {
  const scheme = useAppScheme()
  const versionText = useAppVersion()
  const legal = useExternalLegal(site)
  const [reporting, setReporting] = useState(false)
  const [copiedVersion, setCopiedVersion] = useState(false)

  function handleOpenChange(next: boolean) {
    if (!next) {
      setReporting(false)
      setCopiedVersion(false)
    }
    onOpenChange(next)
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange} snapPoints={[0.9]}>
      <SheetContent
        className={`h-[88dvh] bg-muted px-4 pt-3 ${scheme.value === 'dark' ? 'scheme-dark' : 'scheme-light'}`}
      >
        <SheetHeader className="px-1">
          <SheetTitle>{reporting ? 'Report a bug or feedback' : 'Settings'}</SheetTitle>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6">
          {reporting && feedback ? (
            <Card className="p-4">
              <FeedbackForm api={feedback} onClose={() => setReporting(false)} />
            </Card>
          ) : (
            <>
              {legal.error && (
                <p
                  role="alert"
                  className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {legal.error}
                </p>
              )}

              {api && onOpenLogin && (
                <ProfileCard
                  api={api}
                  signedIn={signedIn}
                  onOpen={() => {
                    handleOpenChange(false)
                    setTimeout(onOpenLogin, 120)
                  }}
                />
              )}

              <PurchasesSection />

              <Card className="gap-0 overflow-hidden p-0">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    className="flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-left text-sm font-medium text-foreground hover:bg-accent"
                    aria-label={`Appearance, ${APPEARANCE_LABELS[scheme.setting]}`}
                  >
                    <span>Appearance</span>
                    <span className="text-sm text-muted-foreground">
                      {APPEARANCE_LABELS[scheme.setting]} ⌵
                    </span>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup
                      value={scheme.setting}
                      onValueChange={(value) => {
                        if (value === 'system' || value === 'light' || value === 'dark') {
                          scheme.set(value)
                        }
                      }}
                    >
                      <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>

                {feedback && (
                  <>
                    <Separator />
                    <Button
                      variant="ghost"
                      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left"
                      onClick={() => setReporting(true)}
                    >
                      <span className="text-sm font-medium text-foreground">
                        Report bug or feedback
                      </span>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ›
                      </span>
                    </Button>
                  </>
                )}
              </Card>

              <Card className="gap-0 overflow-hidden p-0">
                {legal.canOpen && (
                  <>
                    <Button
                      variant="ghost"
                      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left"
                      onClick={legal.openPrivacy}
                    >
                      <span className="text-sm font-medium text-foreground">Privacy Policy</span>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ↗
                      </span>
                    </Button>
                    <Separator />
                    <Button
                      variant="ghost"
                      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left"
                      onClick={legal.openTerms}
                    >
                      <span className="text-sm font-medium text-foreground">Terms of Use</span>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ↗
                      </span>
                    </Button>
                    <Separator />
                  </>
                )}
                <Button
                  variant="ghost"
                  className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left"
                  onClick={() => {
                    void One.Clipboard.setString(versionText)
                      .then((ok) => {
                        if (ok) setCopiedVersion(true)
                      })
                      .catch(() => {})
                  }}
                >
                  <span className="text-sm font-medium text-foreground">Version</span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {copiedVersion ? 'Copied' : versionText}
                  </span>
                </Button>
              </Card>

              {api && signedIn && (
                <SignOutSection api={api} onDone={() => handleOpenChange(false)} />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
