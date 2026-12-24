import { DocsRoute } from '@disposabl/kit/client/content/DocsRoute'
import { loadDocsRoute } from '@disposabl/kit/client/content/load-docs'
import { useLoader, type LoaderProps } from 'one'
import { apiEnabled, project } from '../lib/features'
import { AppLogo } from '../components/AppLogo'

export const hydrate = 'intent' as const

export async function loader({ path }: LoaderProps) {
  return loadDocsRoute(path, apiEnabled)
}

export default function Route() {
  return <DocsRoute data={useLoader(loader)} appName={project.name} logo={<AppLogo size={24} />} />
}
