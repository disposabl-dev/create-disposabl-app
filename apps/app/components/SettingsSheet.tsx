import type { AuthApi } from '@disposabl/kit/client/auth'
import {
  useAppScheme,
  useAppVersion,
  useExternalLegal,
  usePurchases,
  type SchemeSetting,
} from '@disposabl/kit/client/auth/hooks'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { One } from 'one'
import { useState } from 'react'
import { features } from '../lib/features'
import { useI18n, useT, type AppLocale } from '../lib/i18n'
import { AccountActions } from './auth/AccountActions'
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

const APPEARANCE_KEYS: Record<
  SchemeSetting,
  'settings.appearance.system' | 'settings.appearance.light' | 'settings.appearance.dark'
> = {
  system: 'settings.appearance.system',
  light: 'settings.appearance.light',
  dark: 'settings.appearance.dark',
}

function ProfileCard({
  label: accountLabel,
  signedIn,
  onOpen,
}: {
  label?: string
  signedIn?: boolean
  onOpen: () => void
}) {
  const t = useT()
  const label = signedIn ? (accountLabel ?? t('nav.account')) : t('settings.signInPrompt')
  const initials = accountLabel ? accountLabel.slice(0, 2).toUpperCase() : '?'

  return (
    <Card className="p-0">
      <Button
        variant="ghost"
        className="flex min-h-[72px] w-full items-center justify-between gap-3.5 rounded-xl px-4 py-3 text-start"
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
              {signedIn ? t('settings.manageAccount') : t('settings.syncData')}
            </span>
          </div>
        </div>
        <span
          aria-hidden="true"
          className="inline-block text-base text-muted-foreground rtl:scale-x-[-1]"
        >
          ›
        </span>
      </Button>
    </Card>
  )
}

function PurchasesSection() {
  const t = useT()
  const purchases = usePurchases()
  if (!purchases.enabled) return null

  return (
    <Card className="gap-0 overflow-hidden p-0">
      <Button
        variant="ghost"
        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-start"
        disabled={purchases.pending}
        onClick={() => void purchases.manageSubscriptions()}
      >
        <span className="text-sm font-medium text-foreground">{t('settings.subscription')}</span>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">{purchases.plan}</Badge>
          <span aria-hidden="true" className="inline-block text-muted-foreground rtl:scale-x-[-1]">
            ›
          </span>
        </div>
      </Button>
      <Separator />
      <Button
        variant="ghost"
        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-start"
        disabled={purchases.pending}
        onClick={() => void purchases.restore()}
      >
        <span className="text-sm font-medium text-foreground">
          {t('settings.restorePurchases')}
        </span>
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

export type SettingsSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  accountLabel?: string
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
  accountLabel,
  feedback,
  site,
  signedIn,
  onOpenLogin,
}: SettingsSheetProps) {
  const i18n = useI18n()
  const { t } = i18n
  const scheme = useAppScheme()
  const versionText = useAppVersion()
  const legal = useExternalLegal(site)
  const [reporting, setReporting] = useState(false)
  const [copiedVersion, setCopiedVersion] = useState(false)

  const appearanceLabel = t(APPEARANCE_KEYS[scheme.setting])
  const languageLabel =
    i18n.setting === 'system'
      ? t('settings.language.system')
      : (i18n.manifest[i18n.setting]?.nativeName ?? i18n.setting)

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
          <SheetTitle>{reporting ? t('settings.reportTitle') : t('settings.title')}</SheetTitle>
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
                  label={accountLabel}
                  signedIn={signedIn}
                  onOpen={() => {
                    handleOpenChange(false)
                    setTimeout(onOpenLogin, 120)
                  }}
                />
              )}

              {open && !features.paymentsEnabled && <PurchasesSection />}

              <Card className="gap-0 overflow-hidden p-0">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    className="flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-start text-sm font-medium text-foreground hover:bg-accent"
                    aria-label={`${t('settings.appearance')}, ${appearanceLabel}`}
                  >
                    <span>{t('settings.appearance')}</span>
                    <span className="text-sm text-muted-foreground">{appearanceLabel} ⌵</span>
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
                      <DropdownMenuRadioItem value="system">
                        {t('settings.appearance.system')}
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="light">
                        {t('settings.appearance.light')}
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="dark">
                        {t('settings.appearance.dark')}
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>

                {i18n.locales.length > 1 && (
                  <>
                    <Separator />
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        className="flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-start text-sm font-medium text-foreground hover:bg-accent"
                        aria-label={`${t('settings.language')}, ${languageLabel}`}
                      >
                        <span>{t('settings.language')}</span>
                        <span className="text-sm text-muted-foreground">{languageLabel} ⌵</span>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuRadioGroup
                          value={i18n.setting}
                          onValueChange={(value) => {
                            if (value === 'system') {
                              i18n.setLocale('system')
                            } else if (i18n.locales.includes(value as AppLocale)) {
                              i18n.setLocale(value as AppLocale)
                            }
                          }}
                        >
                          <DropdownMenuRadioItem value="system">
                            {t('settings.language.system')}
                          </DropdownMenuRadioItem>
                          {i18n.locales.map((code) => (
                            <DropdownMenuRadioItem key={code} value={code}>
                              {i18n.manifest[code]?.nativeName ?? code}
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                )}

                {feedback && (
                  <>
                    <Separator />
                    <Button
                      variant="ghost"
                      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-start"
                      onClick={() => setReporting(true)}
                    >
                      <span className="text-sm font-medium text-foreground">
                        {t('settings.reportFeedback')}
                      </span>
                      <span
                        aria-hidden="true"
                        className="inline-block text-muted-foreground rtl:scale-x-[-1]"
                      >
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
                      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-start"
                      onClick={legal.openPrivacy}
                    >
                      <span className="text-sm font-medium text-foreground">
                        {t('settings.privacyPolicy')}
                      </span>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ↗
                      </span>
                    </Button>
                    <Separator />
                    <Button
                      variant="ghost"
                      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-start"
                      onClick={legal.openTerms}
                    >
                      <span className="text-sm font-medium text-foreground">
                        {t('settings.termsOfUse')}
                      </span>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ↗
                      </span>
                    </Button>
                    <Separator />
                  </>
                )}
                <Button
                  variant="ghost"
                  className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-start"
                  onClick={() => {
                    void One.Clipboard.setString(versionText)
                      .then((ok) => {
                        if (ok) setCopiedVersion(true)
                      })
                      .catch(() => {})
                  }}
                >
                  <span className="text-sm font-medium text-foreground">
                    {t('settings.version')}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {copiedVersion ? t('settings.copied') : versionText}
                  </span>
                </Button>
              </Card>

              {api && signedIn && open && (
                <AccountActions api={api} onSignedOut={() => handleOpenChange(false)} />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
