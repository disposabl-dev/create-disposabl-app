import { useWebAuth } from '@disposabl/kit/client/auth/web'
import { hasBlog, hasDocs } from '@disposabl/kit/content'
import { apiEnabled, authenticationEnabled, project } from '@disposabl/kit/features'
import { useConvexAuth } from 'convex/react'
import { Head, Link } from 'one'
import { lazy, Suspense, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import Home from '../components/Home'
import { Button, buttonVariants } from '../components/ui/button'

const LazyFeedbackDialog = lazy(() =>
  import('../components/FeedbackDialog').then((m) => ({ default: m.FeedbackDialog })),
)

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
  const [feedbackMounted, setFeedbackMounted] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  return (
    <>
      <Head>
        <title>{project.name}</title>
      </Head>
      <Home
        actions={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {authenticationEnabled && connection ? <ConnectedAuthActions /> : null}
            {hasDocs ? (
              <a href="/docs" className={buttonVariants({ variant: 'ghost' })}>
                Docs
              </a>
            ) : null}
            {hasBlog ? (
              <a href="/blog" className={buttonVariants({ variant: 'ghost' })}>
                Blog
              </a>
            ) : null}
            {apiEnabled ? (
              <a href="/openapi" className={buttonVariants({ variant: 'ghost' })}>
                API
              </a>
            ) : null}
            <Button
              variant="ghost"
              aria-haspopup="dialog"
              aria-expanded={feedbackOpen}
              onClick={() => {
                setFeedbackMounted(true)
                setFeedbackOpen(true)
              }}
            >
              Feedback
            </Button>
            {feedbackMounted ? (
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
