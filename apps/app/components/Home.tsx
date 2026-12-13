import './theme.css'
import { Starter } from '@disposabl/kit/client/starter'
import type { ReactNode } from 'react'

export default function Home({ actions }: { actions?: ReactNode }) {
  return (
    <Starter actions={actions}>
      <h1>
        Your app is running<span aria-hidden="true">.</span>
      </h1>
      <p>
        Edit <code>apps/app/components/Home.tsx</code> and save to see your changes here.
      </p>
    </Starter>
  )
}
