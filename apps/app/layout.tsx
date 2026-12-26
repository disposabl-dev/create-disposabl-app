import './styles/globals.css'
import { RootShell } from '@disposabl/kit/client/shell'
import { appI18nConfig } from './lib/i18n'

export default function Layout() {
  const entry = appI18nConfig.manifest[appI18nConfig.defaultLocale]
  return <RootShell lang={appI18nConfig.defaultLocale} dir={entry.dir} />
}
