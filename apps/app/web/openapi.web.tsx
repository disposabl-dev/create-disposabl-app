import { hasDocs } from '../content.generated'
import { OpenApiRoute } from '@disposabl/kit/client/content/OpenApiRoute'
import { loadOpenApiRoute } from '@disposabl/kit/client/content/load-openapi'
import { useLoader } from 'one'
import { project } from '../lib/features'
import { AppLogo } from '../components/AppLogo'

export const hydrate = 'intent' as const

export async function loader() {
  return loadOpenApiRoute(hasDocs)
}

export default function Route() {
  return (
    <OpenApiRoute data={useLoader(loader)} appName={project.name} logo={<AppLogo size={24} />} />
  )
}
