import { LegalRoute } from '@disposabl/kit/client/content/LegalRoute'
import { features } from '../lib/features'
import { AppLogo } from '../components/AppLogo'

export const hydrate = 'intent' as const

export default function Route() {
  return <LegalRoute features={features} logo={<AppLogo />} />
}
