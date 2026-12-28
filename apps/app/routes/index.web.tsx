import { useConvexAvailable } from '@disposabl/kit/client/auth'
import { useWebAuth } from '@disposabl/kit/client/auth/web'
import { buildNotificationsApi, NotificationControl } from '@disposabl/kit/client/notifications/ui'
import { SeoHead } from '@disposabl/kit/client/seo'
import {
  buildSoftwareApplicationLd,
  buildWebSiteLd,
  toAbsoluteUrl,
} from '@disposabl/kit/client/seo/schema'
import { Button, buttonVariants } from '@disposabl/kit/client/ui'
import { useConvexAuth } from 'convex/react'
import { Link } from 'one'
import { lazy, Suspense, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import Home from '../components/Home'
import { hasBlog, hasDocs } from '../content.generated'
import { apiEnabled, authenticationEnabled, features, project } from '../lib/features'

const LazyFeedbackDialog = lazy(() =>
  import('@disposabl/kit/client/feedback/ui').then((m) => ({ default: m.FeedbackDialog })),
)
const notificationsApi = buildNotificationsApi(api.notifications, api.pushWorker.webKey)

const contentLinks = [
  { href: '/docs', label: 'Docs', enabled: hasDocs },
  { href: '/blog', label: 'Blog', enabled: hasBlog },
  { href: '/openapi', label: 'API', enabled: apiEnabled },
  { href: '/changelog', label: 'Changelog', enabled: true },
].filter((link) => link.enabled)

function ConnectedPush() {
  const { isAuthenticated } = useConvexAuth()
  return <NotificationControl api={notificationsApi} signedIn={isAuthenticated} />
}

function ConnectedAuthActions() {
  const { isAuthenticated } = useConvexAuth()
  if (isAuthenticated) {
    return (
      <Link href="/sign-in" className={buttonVariants({ variant: 'outline' })}>
        Account
      </Link>
    )
  }
  return (
    <>
      <Link href="/sign-in" className={buttonVariants({ variant: 'ghost' })}>
        Sign in
      </Link>
      <Link href="/get-started" className={buttonVariants({ variant: 'default' })}>
        Get started
      </Link>
    </>
  )
}

export default function Index() {
  const connection = useWebAuth()
  const convexReady = useConvexAvailable()
  const [feedbackOpen, setFeedbackOpen] = useState<boolean>()

  return (
    <>
      <SeoHead
        title={features.seo.title}
        description={features.seo.description}
        path="/"
        siteUrl={features.siteUrl}
        siteName={project.name}
        keywords={features.seo.keywords}
        twitterSite={features.seo.twitter}
        image={features.seo.ogImage ?? '/og/home.png'}
        jsonLd={[
          buildWebSiteLd({
            name: project.name,
            description: features.seo.description,
            url: features.siteUrl,
            publisherName: features.developerName,
          }),
          buildSoftwareApplicationLd({
            name: project.name,
            description: features.seo.description,
            url: features.siteUrl,
            image: toAbsoluteUrl(features.seo.ogImage ?? '/og/home.png', features.siteUrl),
            applicationCategory: features.seo.applicationCategory,
            operatingSystem: (project.platforms ?? ['web']).join(', '),
            version: features.appVersion,
            developerName: features.developerName,
          }),
        ]}
      />
      <Home
        actions={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {authenticationEnabled && connection ? <ConnectedAuthActions /> : null}
            {convexReady &&
              features.notificationsEnabled &&
              (authenticationEnabled && connection ? (
                <ConnectedPush />
              ) : (
                <NotificationControl api={notificationsApi} signedIn={false} />
              ))}
            {contentLinks.map(({ href, label }) => (
              <a key={href} href={href} className={buttonVariants({ variant: 'ghost' })}>
                {label}
              </a>
            ))}
            {convexReady && (
              <Button
                variant="ghost"
                aria-haspopup="dialog"
                aria-expanded={!!feedbackOpen}
                onClick={() => setFeedbackOpen(true)}
              >
                Feedback
              </Button>
            )}
            {convexReady && feedbackOpen !== undefined ? (
              <Suspense fallback={null}>
                <LazyFeedbackDialog
                  api={api.feedback}
                  open={feedbackOpen}
                  onOpenChange={setFeedbackOpen}
                />
              </Suspense>
            ) : null}
          </div>
        }
      />
    </>
  )
}
