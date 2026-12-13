import { useAuthActions } from '@convex-dev/auth/react'
import type { McpServer } from '@convex-dev/mcp'
import { useMutation, useQuery } from 'convex/react'
import type { ApiFromModules } from 'convex/server'
import { One, SchemeProvider, Slot, useUserScheme, getUserScheme, setUserScheme } from 'one'
import { Menu, Scroll, Sheet, Switch } from 'one/ui'
import { useEffect, useState, type ComponentType } from 'react'
import { billingEnabled } from '../../features'
import type { AuthApi } from '../auth/client'
import { examples, Welcome } from './Welcome'

type Mcp = ApiFromModules<{ mcp: ReturnType<McpServer['api']> }>['mcp']
export type ConnectionApi = Pick<Mcp, 'listConnections' | 'revokeConnection'>
type Props = {
  home: ComponentType
  connections?: ConnectionApi
  api?: AuthApi
  site?: string
  signedIn?: boolean
  paused?: boolean
  onLogin?: () => void
}

export function Layout() {
  useEffect(() => {
    // Apply the stored appearance to the system sheet on cold launch.
    setUserScheme(getUserScheme().setting)
  }, [])
  return (
    <SchemeProvider>
      <Slot />
    </SchemeProvider>
  )
}

const paths = {
  Home: 'M2 11 12 3l10 8M4 10v11h6v-6h4v6h6V10',
  Apps: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  Guides: 'M12 6Q7 2 2 5v15q5-3 10 0 5-3 10 0V5q-5-3-10 1v14',
  person: 'M17 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0M3 22a9 7 0 0 1 18 0',
  gear: 'm10 2-.6 2.5-2 .9L5 4.1 2.7 7l1.5 2-.6 2.2L1.5 12l.7 3.6 2.5.2 1.4 1.8-.6 2.5L9 21.7l1.5-1.9h3l1.5 1.9 3.5-1.6-.6-2.5 1.4-1.8 2.5-.2.7-3.6-2.1-.8-.6-2.2 1.5-2L19 4.1l-2.4 1.3-2-.9L14 2zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 7v.3m-2 4h2v5m-2 0h4',
  close: 'M4 4l16 16M4 20 20 4',
  moon: 'M21 14A9.7 9.7 0 0 1 10 3a9.5 9.5 0 1 0 11 11',
  globe:
    'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 12a4 10 0 1 1-8 0 4 10 0 1 1 8 0M2 12h20M5 5h14M5 19h14',
  haptics: 'M2 11v2m4-6v10m4-14v18m4-14v10m4-12v14m4-8v2',
  link: 'M10 13a5 5 0 0 0 7 .1l3-3a5 5 0 0 0-7-7L11 5m3 6a5 5 0 0 0-7-.1l-3 3a5 5 0 0 0 7 7l2-2',
  logout: 'M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6m-1-9h11m-5-5 5 5-5 5',
  star: 'm12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z',
  restore: 'M12 2l4 4-4 4m4-4h-5a8 8 0 1 0 9 9',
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

const terms = '/legal/terms-of-use'
const privacy = '/legal/privacy'
function useLegal() {
  const [failed, setFailed] = useState(false)
  const legal = (site: string, path: string) => {
    setFailed(false)
    void One.Linking.open(new URL(path, site).href).catch(() => setFailed(true))
  }
  return { legal, error: failed && <span role="alert">Couldn’t open the browser.</span> }
}

function Agreement({ site }: { site?: string }) {
  const { legal, error } = useLegal()
  return (
    <div className="mobile-agreement">
      {error}
      <span>By continuing, you agree to our</span>
      <div className="mobile-inline">
        <button disabled={!site} onClick={() => site && legal(site, privacy)}>
          Privacy Policy
        </button>
        <span>and</span>
        <button disabled={!site} onClick={() => site && legal(site, terms)}>
          Terms of Use
        </button>
      </div>
    </div>
  )
}

function usePreference(key: string, fallback: string) {
  const [value, set] = useState(() => One.Storage.getItem(key) ?? fallback)
  return [
    value,
    (next: string) => {
      One.Storage.setItem(key, next)
      set(next)
    },
  ] as const
}

function Picker({
  label,
  icon,
  items,
  value,
  select,
}: {
  label: string
  icon?: keyof typeof paths
  items: readonly string[]
  value: string
  select: (value: string) => void
}) {
  return (
    <Menu.Root>
      <Menu.Trigger className="settings-row" aria-label={label}>
        {icon ? <Icon name={icon} /> : <span className="accent-dot" />}
        <span className="settings-label">{label}</span>
        <span className="accent-text">{value} ⌵</span>
      </Menu.Trigger>
      <Menu.Popup align="end">
        <Menu.RadioGroup value={value} onValueChange={select}>
          {items.map((item) => (
            <Menu.RadioItem key={item} value={item}>
              {item}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Popup>
    </Menu.Root>
  )
}

function Profile({
  api,
  signedIn,
  es,
  open,
}: {
  api: AuthApi
  signedIn?: boolean
  es: boolean
  open: () => void
}) {
  const account = useQuery(api.account, signedIn ? {} : 'skip')
  const label = signedIn
    ? (account?.label ?? (es ? 'Cuenta' : 'Account'))
    : es
      ? 'Registrarse / Iniciar sesión'
      : 'Sign up / Sign in'
  return (
    <button className="settings-profile" aria-label={label} onClick={open}>
      <div className="settings-avatar" aria-hidden="true">
        {account ? (
          <strong>{account.label.slice(0, 2).toUpperCase()}</strong>
        ) : (
          <Icon name="person" size={30} />
        )}
      </div>
      <strong className="settings-label">{label}</strong>
      <span aria-hidden="true">›</span>
    </button>
  )
}

function Connections({ api, es }: { api: ConnectionApi; es: boolean }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const list = useQuery(api.listConnections, open ? {} : 'skip')
  const revoke = useMutation(api.revokeConnection)
  return (
    <div className="settings-group">
      <button className="settings-row" onClick={() => setOpen(!open)}>
        <Icon name="link" />
        <span className="settings-label">{es ? 'Conexiones' : 'Connections'}</span>
        <span>{open ? '⌄' : '›'}</span>
      </button>
      {failed && <span role="alert">{es ? 'Inténtalo de nuevo' : 'Couldn’t revoke access.'}</span>}
      {open && list?.length === 0 && (
        <span className="settings-row">{es ? 'Sin conexiones' : 'No connected apps or keys'}</span>
      )}
      {open &&
        list?.map(({ id, name }) => (
          <div key={id} className="settings-row">
            <span className="settings-label">{name}</span>
            <Menu.Root>
              <Menu.Trigger className="accent-text">{es ? 'Revocar' : 'Revoke'}</Menu.Trigger>
              <Menu.Popup>
                <Menu.Item
                  destructive
                  onClick={() => {
                    setFailed(false)
                    void revoke({ id }).catch(() => setFailed(true))
                  }}
                >
                  {es ? 'Confirmar revocación' : 'Confirm revocation'}
                </Menu.Item>
              </Menu.Popup>
            </Menu.Root>
          </div>
        ))}
    </div>
  )
}

function SignOut({ es, close }: { es: boolean; close: () => void }) {
  const { signOut } = useAuthActions()
  const [failed, setFailed] = useState(false)
  return (
    <button
      className="settings-row settings-exit"
      onClick={() => void signOut().then(close, () => setFailed(true))}
    >
      <Icon name="logout" />
      <strong>
        {failed ? (es ? 'Reintentar' : 'Retry sign out') : es ? 'Cerrar sesión' : 'Sign out'}
      </strong>
    </button>
  )
}

function Purchases({ es }: { es: boolean }) {
  const [plan, setPlan] = useState<string>()
  const [notice, setNotice] = useState<string>()
  async function read(restore = false) {
    try {
      if (restore) await One.Purchases.sync()
      const owned = await One.Purchases.getCurrentEntitlements()
      setPlan(owned.find((item) => item.productType === 'autoRenewable')?.productId)
      if (restore)
        setNotice(
          owned.length
            ? es
              ? 'Compras restauradas'
              : 'Purchases restored'
            : es
              ? 'No hay compras'
              : 'No purchases to restore',
        )
    } catch {
      if (restore) setNotice(es ? 'No se pudo restaurar' : 'Couldn’t restore purchases')
    }
  }
  useEffect(() => {
    void read()
  }, [])
  return (
    <div className="settings-group">
      <button
        className="settings-row"
        onClick={() =>
          void One.Purchases.showManageSubscriptions().then(
            () => read(),
            () => setNotice(es ? 'No disponible' : 'Subscriptions unavailable'),
          )
        }
      >
        <Icon name="star" />
        <span className="settings-label">{es ? 'Suscripción' : 'Subscription'}</span>
        <span>{plan ?? (es ? 'Gratis' : 'Free')} ›</span>
      </button>
      <button className="settings-row" onClick={() => void read(true)}>
        <Icon name="restore" />
        <span>{es ? 'Restaurar compras' : 'Restore purchases'}</span>
      </button>
      {notice && (
        <span role="status" className="settings-row">
          {notice}
        </span>
      )}
    </div>
  )
}

const tabs = ['Home', 'Apps', 'Guides'] as const
const colors = { Coral: '#ff4549', Blue: '#358aff', Violet: '#aa73ff' }
const languages = ['System', 'English', 'Español']

function MobileScreen({ home: Home, api, site, signedIn, paused, onLogin, connections }: Props) {
  const { setting, set, value: scheme } = useUserScheme()
  const { legal, error } = useLegal()
  const locale = Intl.DateTimeFormat().resolvedOptions().locale
  const [language, setLanguage] = usePreference('language', 'System')
  const [color, setColor] = usePreference('accent', 'Coral')
  const [feedback, setFeedback] = usePreference('haptics', 'on')
  const [tab, setTab] = useState(0)
  const [guest, setGuest] = useState(false)
  const [settings, setSettings] = useState(false)
  const es = language === 'Español' || (language === 'System' && locale.startsWith('es'))
  const haptics = feedback === 'on'
  const titles = es ? ['Inicio', 'Apps', 'Guías'] : tabs
  const accent =
    scheme === 'light' && color === 'Coral'
      ? '#c32a32'
      : (colors[color as keyof typeof colors] ?? colors.Coral)
  const { version, build } = One.AppInfo
  const versionText = version
    ? 'v' + version + (build ? ' (' + build + ')' : '')
    : (One.AppInfo.name ?? 'App')
  const login = () => {
    setSettings(false)
    onLogin?.()
  }
  const explore = () => setGuest(true)
  useEffect(() => {
    if (signedIn) {
      setGuest(false)
      setTab(0)
      setSettings(false)
    }
  }, [signedIn])
  if (!guest && !signedIn)
    return (
      <Welcome
        onContinue={onLogin ?? explore}
        onExplore={explore}
        paused={paused}
        spanish={es}
        language={setLanguage}
        haptics={haptics}
      />
    )
  return (
    <main
      aria-hidden={paused}
      className={'mobile-shell mobile-' + scheme}
      style={{ '--accent': accent }}
    >
      <header className="mobile-heading">
        <h1>{titles[tab]}</h1>
        <button
          className="mobile-circle"
          aria-label={es ? 'Ajustes' : 'Settings'}
          onClick={() => {
            if (haptics) One.Haptics.selection()
            setSettings(true)
          }}
        >
          <Icon name="gear" size={27} />
        </button>
      </header>
      <div className="mobile-body">
        {tab === 0 ? (
          <Home />
        ) : (
          <Scroll style={{ flex: 1 }}>
            {tab === 1 ? (
              examples.map(([image, title]) => (
                <div className="app-example" key={title}>
                  <img src={image} alt="" />
                  <strong>{title}</strong>
                </div>
              ))
            ) : (
              <div className="app-example">
                <strong>{es ? 'Personaliza tu app' : 'Make it yours'}</strong>
                <p>
                  {es
                    ? 'Edita Home.tsx para cambiar la pantalla de inicio.'
                    : 'Edit Home.tsx to change the Home screen.'}
                </p>
                <p>
                  {es
                    ? 'Cambia el nombre en disposabl.json y el logo en app-icon.png.'
                    : 'Set the name in disposabl.json and replace app-icon.png with your logo.'}
                </p>
              </div>
            )}
          </Scroll>
        )}
      </div>
      <nav className="mobile-tabs">
        {tabs.map((item, i) => (
          <button
            key={item}
            aria-pressed={tab === i}
            className={tab === i ? 'tab-active' : 'tab'}
            onClick={() => {
              if (tab !== i && haptics) One.Haptics.selection()
              setTab(i)
            }}
          >
            <Icon name={item} size={26} />
            <span>{titles[i]}</span>
          </button>
        ))}
      </nav>
      <Sheet.Root open={settings} onOpenChange={setSettings} snapPoints={[0.93]}>
        <Sheet.Viewport>
          <Sheet.Backdrop />
          <Sheet.Popup className={'settings-sheet mobile-' + scheme} style={{ '--accent': accent }}>
            <header className="settings-header">
              <button
                className="mobile-circle"
                aria-label={es ? 'Cerrar' : 'Close'}
                onClick={() => setSettings(false)}
              >
                <Icon name="close" size={25} />
              </button>
              <strong>{es ? 'Ajustes' : 'Settings'}</strong>
              <Menu.Root>
                <Menu.Trigger className="mobile-circle" aria-label={es ? 'Información' : 'Info'}>
                  <Icon name="info" size={27} />
                </Menu.Trigger>
                <Menu.Popup align="end">
                  {site && (
                    <Menu.Item onClick={() => legal(site, terms)}>
                      <Menu.ItemIcon ios={{ name: 'doc.text' }} />
                      {es ? 'Términos de uso' : 'Terms of use'}
                    </Menu.Item>
                  )}
                  {site && (
                    <Menu.Item onClick={() => legal(site, privacy)}>
                      <Menu.ItemIcon ios={{ name: 'lock' }} />
                      {es ? 'Privacidad' : 'Privacy policy'}
                    </Menu.Item>
                  )}
                  <Menu.Item onClick={() => void One.Clipboard.setString(versionText)}>
                    <Menu.ItemIcon ios={{ name: 'doc.on.doc' }} />
                    {versionText}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Root>
            </header>
            <Scroll style={{ flex: 1 }}>
              <div className="settings-content">
                {error}
                {api && onLogin && <Profile api={api} signedIn={signedIn} es={es} open={login} />}
                {billingEnabled && settings && One.platform === 'ios' && <Purchases es={es} />}
                {signedIn && connections && <Connections api={connections} es={es} />}
                <div className="settings-group">
                  <Picker
                    icon="moon"
                    label={es ? 'Apariencia' : 'Appearance'}
                    items={['System', 'Light', 'Dark']}
                    value={setting[0]!.toUpperCase() + setting.slice(1)}
                    select={(value) =>
                      set(value === 'Light' ? 'light' : value === 'Dark' ? 'dark' : 'system')
                    }
                  />
                  <Picker
                    label={es ? 'Color de acento' : 'Accent color'}
                    items={Object.keys(colors)}
                    value={color}
                    select={setColor}
                  />
                  <Picker
                    icon="globe"
                    label={es ? 'Idioma' : 'App language'}
                    items={languages}
                    value={language}
                    select={setLanguage}
                  />
                  <div className="settings-row">
                    <Icon name="haptics" />
                    <span className="settings-label">{es ? 'Vibración' : 'Haptic feedback'}</span>
                    <Switch.Root
                      style={{ accentColor: accent }}
                      aria-label={es ? 'Vibración' : 'Haptic feedback'}
                      checked={haptics}
                      onCheckedChange={(next) => {
                        setFeedback(next ? 'on' : 'off')
                        if (next) One.Haptics.selection()
                      }}
                    >
                      <Switch.Thumb />
                    </Switch.Root>
                  </div>
                </div>
                {signedIn && <SignOut es={es} close={() => setSettings(false)} />}
              </div>
            </Scroll>
          </Sheet.Popup>
        </Sheet.Viewport>
      </Sheet.Root>
    </main>
  )
}

export const mobile = {
  Screen: MobileScreen,
  Agreement,
  useScheme: () => useUserScheme().value,
}
