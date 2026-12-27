import { useWebAuth } from '@disposabl/kit/client/auth/web'
import { hasBlog, hasDocs } from '../content.generated'
import { apiEnabled, authenticationEnabled, project } from '../lib/features'
import { useConvex, useConvexAuth } from 'convex/react'
import { Head, Link } from 'one'
import { lazy, Suspense, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { NotificationControl } from '../components/NotificationControl'
import { features } from '../lib/features'
import Home from '../components/Home'
import { Button, buttonVariants } from '../components/ui/button'

const LazyFeedbackDialog = lazy(() =>
  import('../components/FeedbackDialog').then((m) => ({ default: m.FeedbackDialog })),
)

const contentLinks = [
  { href: '/docs', label: 'Docs', enabled: hasDocs },
  { href: '/blog', label: 'Blog', enabled: hasBlog },
  { href: '/openapi', label: 'API', enabled: apiEnabled },
  { href: '/changelog', label: 'Changelog', enabled: true },
].filter((link) => link.enabled)

function ConnectedPush() {
  const { isAuthenticated } = useConvexAuth()
  return <NotificationControl signedIn={isAuthenticated} />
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
  const client = useConvex()
  const [feedbackOpen, setFeedbackOpen] = useState<boolean>()

  return (
    <>
      <Head>
        <title>{project.name}</title>
      </Head>
      <Home
        actions={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {authenticationEnabled && connection ? <ConnectedAuthActions /> : null}
            {client &&
              features.notificationsEnabled &&
              (authenticationEnabled && connection ? (
                <ConnectedPush />
              ) : (
                <NotificationControl signedIn={false} />
              ))}
            {contentLinks.map(({ href, label }) => (
              <a key={href} href={href} className={buttonVariants({ variant: 'ghost' })}>
                {label}
              </a>
            ))}
            {client && (
              <Button
                variant="ghost"
                aria-haspopup="dialog"
                aria-expanded={!!feedbackOpen}
                onClick={() => setFeedbackOpen(true)}
              >
                Feedback
              </Button>
            )}
            {client && feedbackOpen !== undefined ? (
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
