import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { Head, Slot, usePathname } from 'one'
import { useEffect } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import project from '../../../disposabl.json'

// One queues links during startup. Also preserve the last guide or form selection
// if the static page is visible before React has attached its handlers.
const earlyChoice = `
  (() => {
    let choice
    const remember = event => {
      choice = event.target.closest('button[data-choice]')?.dataset.choice
    }
    document.addEventListener('click', remember)
    document.addEventListener('app-ready', () => {
      document.removeEventListener('click', remember)
      if (choice) requestAnimationFrame(() => {
        document.querySelector('button[data-choice="' + CSS.escape(choice) + '"]')?.click()
      })
    }, { once: true })
  })()
`

const pageTitles: Record<string, string> = {
  '/connect': 'Connect an agent',
  '/legal/privacy': 'Privacy Policy',
  '/legal/terms-of-use': 'Terms of Use',
}

export default function Layout() {
  const title = pageTitles[usePathname()]
  useEffect(() => {
    document.dispatchEvent(new Event('app-ready'))
  }, [])
  return (
    <>
      <Head>
        <title>{title ? title + ' · ' + project.name : project.name}</title>
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <script>{earlyChoice}</script>
      <WebAuthProvider api={api.auth} url={process.env.VITE_CONVEX_URL || null}>
        <Slot />
      </WebAuthProvider>
    </>
  )
}
