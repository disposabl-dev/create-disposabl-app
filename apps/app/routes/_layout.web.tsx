import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { Head, Slot, useLoader, usePathname } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import project from '../../../disposabl.json'

export function loader() {
  return {
    url:
      process.env.ONE_PUBLIC_CONVEX_URL ||
      process.env.VITE_CONVEX_URL ||
      process.env.CONVEX_URL ||
      null,
  }
}

const pageTitles: Record<string, string> = {
  '/connect': 'Connect an agent',
  '/legal/privacy': 'Privacy Policy',
  '/legal/terms-of-use': 'Terms of Use',
}

export default function Layout() {
  const title = pageTitles[usePathname()]
  const url = useLoader(loader)?.url ?? null
  return (
    <>
      <Head>
        <title>{title ? title + ' · ' + project.name : project.name}</title>
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <WebAuthProvider api={api.auth} url={url}>
        <Slot />
      </WebAuthProvider>
    </>
  )
}
