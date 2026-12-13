import { ConvexReactClient } from 'convex/react'
import type { ApiFromModules } from 'convex/server'
import type { setupAuth } from '../../server/auth/setup'
import type { desktopAuth } from '../../server/auth/desktop'

// One client per app. Convex connects when the first subscription mounts.
const url = process.env.VITE_CONVEX_URL
export const client = url ? new ConvexReactClient(url) : null

export type AuthApi = ApiFromModules<{
  auth: ReturnType<typeof setupAuth> & ReturnType<typeof desktopAuth>
}>['auth']
export type Mode = 'sign-in' | 'sign-up'
export type Provider = 'google' | 'apple'
export type Social = {
  google: boolean
  apple: boolean
  signIn: (provider: Provider) => Promise<void>
  error?: string
}
