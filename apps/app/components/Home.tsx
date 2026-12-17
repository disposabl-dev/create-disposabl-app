import './theme.css'
import { AppLogo } from '@disposabl/kit/client/logo'
import { Screen } from '@disposabl/kit/client/ui'
import type { ReactNode } from 'react'
import project from '../../../disposabl.json'

export default function Home({ actions }: { actions?: ReactNode }) {
  return (
    <Screen scroll={false} maxWidth={560}>
      <main className="home">
        <AppLogo size={72} />
        <h1>{project.name}</h1>
        <p>
          Edit <code>Home.tsx</code> to get started.
        </p>
        {actions}
      </main>
    </Screen>
  )
}
