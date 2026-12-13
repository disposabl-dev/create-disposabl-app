import { One, Slot } from 'one'
import { useEffect } from 'react'

export default function Layout() {
  useEffect(() => {
    if (!One.Updates.isEnabled) return

    // Stage verified updates for the next launch. Offline starts use the installed app.
    const download = () => void One.Updates.fetch().catch(() => {})
    download()
    return One.AppState.subscribe((state) => {
      if (state === 'active') download()
    })
  }, [])

  return <Slot />
}
