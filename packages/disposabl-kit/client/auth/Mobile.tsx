import { useAuthActions } from '@convex-dev/auth/react'
import { useQuery } from 'convex/react'
import { One, SchemeProvider, Slot, getUserScheme, setUserScheme, useUserScheme } from 'one'
import { Button, Menu, SafeArea, Scroll, Sheet } from 'one/ui'
import { useEffect, useState, type ReactNode } from 'react'
import { billingEnabled } from '../../features'
import { FeedbackForm, type FeedbackApi } from '../feedback/Feedback'
import type { AuthApi } from './client'

export type MobileHomeProps = {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  signedIn?: boolean
  userLabel?: string
  scheme?: 'light' | 'dark'
}

const ROW_CLASS =
  'settings-row flex min-h-[54px] w-full flex-row items-center gap-3 border-0 bg-transparent p-0 font-sans text-[17px] text-foreground'
const GROUP_CLASS =
  'flex flex-col overflow-hidden rounded-3xl bg-card px-5 [&_.settings-row+.settings-row]:border-t [&_.settings-row+.settings-row]:border-border'
const CIRCLE_BTN_CLASS =
  'flex h-11 w-11 flex-row items-center justify-center rounded-full border border-border bg-secondary p-0 font-sans text-foreground'
const LABEL_CLASS = 'min-w-0 flex-1 text-left wrap-anywhere'

const TERMS = '/legal/terms-of-use'
const PRIVACY = '/legal/privacy'

const paths = {
  person: 'M17 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0M3 22a9 7 0 0 1 18 0',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 7v.3m-2 4h2v5m-2 0h4',
  close: 'M4 4l16 16M4 20 20 4',
  moon: 'M21 14A9.7 9.7 0 0 1 10 3a9.5 9.5 0 1 0 11 11',
  logout: 'M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6m-1-9h11m-5-5 5 5-5 5',
  star: 'm12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z',
  restore: 'M12 2l4 4-4 4m4-4h-5a8 8 0 1 0 9 9',
  bug: 'M8 9h8m-8 4h8m-4-9a3 3 0 0 1 3 3v1h2a2 2 0 0 1 2 2v5a5 5 0 0 1-10 0v-5a2 2 0 0 1 2-2h2V7a3 3 0 0 1 3-3',
}

function Icon({ name, size = 19 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
}

export function Layout() {
  useEffect(() => {
    // Apply the stored appearance to the system sheet on cold launch.
    try {
      setUserScheme(getUserScheme().setting)
    } catch {
      // Appearance bridge may be unavailable on some Android simulators.
    }
  }, [])
  return (
    <SchemeProvider>
      <Slot />
    </SchemeProvider>
  )
}

function useLegal() {
  const [failed, setFailed] = useState(false)
  const openLegal = (site: string, path: string) => {
    setFailed(false)
    void One.Linking.open(new URL(path, site).href).catch(() => setFailed(true))
  }
  return { openLegal, error: failed && <span role="alert">Couldn’t open the browser.</span> }
}

function Agreement({ site }: { site?: string }) {
  const { openLegal, error } = useLegal()
  return (
    <div className="mt-4 flex flex-col items-center gap-1 font-sans text-sm text-muted-foreground">
      {error}
      <span>By continuing, you agree to our</span>
      <div className="flex flex-row items-center gap-1.5">
        <Button
          className="border-0 bg-transparent p-0 font-sans text-sm font-medium text-foreground underline"
          disabled={!site}
          onClick={() => site && openLegal(site, PRIVACY)}
        >
          Privacy Policy
        </Button>
        <span>and</span>
        <Button
          className="border-0 bg-transparent p-0 font-sans text-sm font-medium text-foreground underline"
          disabled={!site}
          onClick={() => site && openLegal(site, TERMS)}
        >
          Terms of Use
        </Button>
      </div>
    </div>
  )
}

function readVersionText(): string {
  try {
    const { version, build, name } = One.AppInfo
    return version ? `v${version}${build ? ` (${build})` : ''}` : (name ?? 'App')
  } catch {
    return 'App'
  }
}

function Profile({
  api,
  signedIn,
  onOpen,
}: {
  api: AuthApi
  signedIn?: boolean
  onOpen: () => void
}) {
  const account = useQuery(api.account, signedIn ? {} : 'skip')
  const label = signedIn ? (account?.label ?? 'Account') : 'Sign up / Sign in'
  return (
    <Button
      className="flex min-h-[84px] w-full flex-row items-center gap-3.5 overflow-hidden rounded-3xl border-0 bg-card px-5 font-sans text-lg text-foreground"
      aria-label={label}
      onClick={onOpen}
    >
      <div
        className="flex h-12 w-12 items-center justify-center rounded-full bg-primary font-bold text-primary-foreground"
        aria-hidden="true"
      >
        {account ? (
          <strong>{account.label.slice(0, 2).toUpperCase()}</strong>
        ) : (
          <Icon name="person" size={24} />
        )}
      </div>
      <strong className={LABEL_CLASS}>{label}</strong>
      <span aria-hidden="true" className="text-muted-foreground">
        ›
      </span>
    </Button>
  )
}

function SignOut({ onDone }: { onDone: () => void }) {
  const { signOut } = useAuthActions()
  const [status, setStatus] = useState<'idle' | 'pending' | 'failed'>('idle')
  return (
    <Button
      className="flex min-h-[54px] w-full flex-row items-center justify-center gap-2.5 overflow-hidden rounded-3xl border-0 bg-card px-5 font-sans text-[17px] font-semibold text-destructive"
      disabled={status === 'pending'}
      onClick={() => {
        setStatus('pending')
        void signOut().then(onDone, () => setStatus('failed'))
      }}
    >
      <Icon name="logout" />
      <span>{status === 'failed' ? 'Retry sign out' : 'Sign out'}</span>
    </Button>
  )
}

function Purchases() {
  const [plan, setPlan] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [pending, setPending] = useState(false)

  async function read(restore = false) {
    setPending(true)
    setNotice(undefined)
    try {
      if (restore) await One.Purchases.sync()
      const owned = await One.Purchases.getCurrentEntitlements()
      setPlan(owned.find((item) => item.productType === 'autoRenewable')?.productId)
      if (restore) setNotice(owned.length ? 'Purchases restored' : 'No purchases to restore')
    } catch {
      if (restore) setNotice('Couldn’t restore purchases')
    } finally {
      setPending(false)
    }
  }

  useEffect(() => {
    void read()
  }, [])

  return (
    <div className={GROUP_CLASS}>
      <Button
        className={ROW_CLASS}
        disabled={pending}
        onClick={() =>
          void One.Purchases.showManageSubscriptions().then(
            () => read(),
            () => setNotice('Subscriptions unavailable'),
          )
        }
      >
        <Icon name="star" />
        <span className={LABEL_CLASS}>Subscription</span>
        <span className="text-muted-foreground">{plan ?? 'Free'} ›</span>
      </Button>
      <Button className={ROW_CLASS} disabled={pending} onClick={() => void read(true)}>
        <Icon name="restore" />
        <span>Restore purchases</span>
      </Button>
      {notice ? (
        <span role="status" className={`${ROW_CLASS} text-sm text-muted-foreground`}>
          {notice}
        </span>
      ) : null}
    </div>
  )
}

export type SettingsSheetProps = {
  open: boolean
  onClose: () => void
  api?: AuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  onLogin?: () => void
}

function SettingsSheet({
  open,
  onClose,
  api,
  feedback,
  site,
  signedIn,
  onLogin,
}: SettingsSheetProps) {
  const { setting, set, value: scheme } = useUserScheme()
  const { openLegal, error } = useLegal()
  const [reporting, setReporting] = useState(false)
  const versionText = readVersionText()

  const close = () => {
    setReporting(false)
    onClose()
  }

  if (!open) return null

  return (
    <Sheet.Root
      open
      onOpenChange={(next) => {
        if (!next) close()
      }}
      snapPoints={[0.93]}
    >
      <Sheet.Viewport>
        <Sheet.Backdrop />
        <Sheet.Popup
          className={`flex h-[90vh] flex-col bg-muted font-sans text-foreground ${scheme === 'dark' ? 'scheme-dark' : 'scheme-light'}`}
        >
          <SafeArea.View edges={['left', 'right', 'bottom']} style={{ flex: 1 }}>
            <header className="flex min-h-[72px] flex-row items-center justify-between px-[18px] text-[19px]">
              <Sheet.Close className={CIRCLE_BTN_CLASS} aria-label="Close">
                <Icon name="close" size={22} />
              </Sheet.Close>
              <strong>Settings</strong>
              <Menu.Root>
                <Menu.Trigger className={CIRCLE_BTN_CLASS} aria-label="Info">
                  <Icon name="info" size={24} />
                </Menu.Trigger>
                <Menu.Popup align="end">
                  {site ? (
                    <Menu.Item onClick={() => openLegal(site, TERMS)}>
                      <Menu.ItemIcon ios={{ name: 'doc.text' }} />
                      Terms of use
                    </Menu.Item>
                  ) : null}
                  {site ? (
                    <Menu.Item onClick={() => openLegal(site, PRIVACY)}>
                      <Menu.ItemIcon ios={{ name: 'lock' }} />
                      Privacy policy
                    </Menu.Item>
                  ) : null}
                  <Menu.Item onClick={() => void One.Clipboard.setString(versionText).catch(() => {})}>
                    <Menu.ItemIcon ios={{ name: 'doc.on.doc' }} />
                    {versionText}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Root>
            </header>
            <Scroll style={{ flex: 1 }}>
              <div className="flex flex-col gap-6 px-[18px] py-5">
                {reporting && feedback ? (
                  <FeedbackForm api={feedback} onClose={() => setReporting(false)} />
                ) : (
                  <>
                    {error}
                    {api && onLogin ? (
                      <Profile
                        api={api}
                        signedIn={signedIn}
                        onOpen={() => {
                          close()
                          setTimeout(onLogin, 120)
                        }}
                      />
                    ) : null}
                    {billingEnabled && One.platform === 'ios' ? <Purchases /> : null}
                    <div className={GROUP_CLASS}>
                      <Menu.Root>
                        <Menu.Trigger
                          className={ROW_CLASS}
                          aria-label={'Appearance, ' + setting[0]!.toUpperCase() + setting.slice(1)}
                        >
                          <Icon name="moon" />
                          <span className={LABEL_CLASS}>Appearance</span>
                          <span className="font-medium text-muted-foreground">
                            {setting[0]!.toUpperCase() + setting.slice(1)} ⌵
                          </span>
                        </Menu.Trigger>
                        <Menu.Popup align="end">
                          <Menu.RadioGroup
                            value={setting[0]!.toUpperCase() + setting.slice(1)}
                            onValueChange={(value) => {
                              try {
                                set(
                                  value === 'Light'
                                    ? 'light'
                                    : value === 'Dark'
                                      ? 'dark'
                                      : 'system',
                                )
                              } catch {
                                // Appearance bridge may be unavailable on some Android simulators.
                              }
                            }}
                          >
                            {['System', 'Light', 'Dark'].map((item) => (
                              <Menu.RadioItem key={item} value={item}>
                                {item}
                              </Menu.RadioItem>
                            ))}
                          </Menu.RadioGroup>
                        </Menu.Popup>
                      </Menu.Root>
                      {feedback ? (
                        <Button className={ROW_CLASS} onClick={() => setReporting(true)}>
                          <Icon name="bug" />
                          <span className={LABEL_CLASS}>Report bug or feedback</span>
                          <span aria-hidden="true" className="text-muted-foreground">
                            ›
                          </span>
                        </Button>
                      ) : null}
                    </div>
                    {signedIn ? <SignOut onDone={close} /> : null}
                  </>
                )}
              </div>
            </Scroll>
          </SafeArea.View>
        </Sheet.Popup>
      </Sheet.Viewport>
    </Sheet.Root>
  )
}

export const mobile = {
  SettingsSheet,
  Agreement,
  useScheme: () => useUserScheme().value,
}
