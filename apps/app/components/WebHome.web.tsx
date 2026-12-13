import { WebAuthMenu, useWebAuth } from '@disposabl/kit/client/auth/web'
import { useEffect } from 'react'
import Home from './Home'

// One queues links during startup. Also preserve the last guide or form selection
// if the static page is visible before React has attached its handlers.
const earlyChoice = `
  (() => {
    let choice
    const remember = event => {
      choice = event.target.closest('button[data-choice]')?.dataset.choice
    }
    document.addEventListener('click', remember)
    document.addEventListener('starter-ready', () => {
      document.removeEventListener('click', remember)
      if (choice) {
        document.querySelector('button[data-choice="' + CSS.escape(choice) + '"]')?.click()
      }
    }, { once: true })
  })()
`

export default function WebHome() {
  const connection = useWebAuth()
  useEffect(() => {
    // Wait for the page inside the auth provider, which replaces the static form.
    if (connection !== undefined) document.dispatchEvent(new Event('starter-ready'))
  }, [connection])

  return (
    <>
      <script>{earlyChoice}</script>
      <Home actions={<WebAuthMenu />} />
    </>
  )
}
