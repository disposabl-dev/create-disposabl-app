import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { Head, Slot, usePathname } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import project from '../../../disposabl.json'

const pageTitles: Record<string, string> = {
  '/connect': 'Connect an agent',
  '/legal/privacy': 'Privacy Policy',
  '/legal/terms-of-use': 'Terms of Use',
}

export default function Layout() {
  const title = pageTitles[usePathname()]
  return (
    <>
      <Head>
        <title>{title ? title + ' · ' + project.name : project.name}</title>
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <WebAuthProvider api={api.auth} url={process.env.VITE_CONVEX_URL || null}>
        <Slot />
      </WebAuthProvider>
    </>
  )
}
