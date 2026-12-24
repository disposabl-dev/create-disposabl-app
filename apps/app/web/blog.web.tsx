import { hasDocs } from '../content.generated'
import { BlogRoute } from '@disposabl/kit/client/content/BlogRoute'
import { loadBlogRoute } from '@disposabl/kit/client/content/load-blog'
import { useLoader, type LoaderProps } from 'one'
import { apiEnabled, project } from '../lib/features'
import { AppLogo } from '../components/AppLogo'

export const hydrate = 'intent' as const

export async function loader({ path }: LoaderProps) {
  return loadBlogRoute(path, apiEnabled, hasDocs)
}

export default function Route() {
  return <BlogRoute data={useLoader(loader)} appName={project.name} logo={<AppLogo size={24} />} />
}
