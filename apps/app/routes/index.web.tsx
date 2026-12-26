import { useWebAuth } from '@disposabl/kit/client/auth/web'
import { useConvex, useConvexAuth } from 'convex/react'
import { Head, Link } from 'one'
import { lazy, Suspense, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import Home from '../components/Home'
import { LanguagePicker } from '../components/LanguagePicker'
import { Button, buttonVariants } from '../components/ui/button'
import { hasBlog, hasDocs } from '../content.generated'
import { apiEnabled, authenticationEnabled, project } from '../lib/features'
import { useT } from '../lib/i18n'

const LazyFeedbackDialog = lazy(() =>
  import('../components/FeedbackDialog').then((m) => ({ default: m.FeedbackDialog })),
)

const contentLinks = [
  { href: '/docs', labelKey: 'nav.docs' as const, enabled: hasDocs },
  { href: '/blog', labelKey: 'nav.blog' as const, enabled: hasBlog },
  { href: '/openapi', labelKey: 'nav.api' as const, enabled: apiEnabled },
  { href: '/changelog', labelKey: 'nav.changelog' as const, enabled: true },
].filter((link) => link.enabled)

function ConnectedAuthActions() {
  const t = useT()
  const { isAuthenticated } = useConvexAuth()
  if (isAuthenticated) {
    return (
      <Link href="/sign-in" className={buttonVariants({ variant: 'outline' })}>
        {t('nav.account')}
      </Link>
    )
  }
  return (
    <>
      <Link href="/sign-in" className={buttonVariants({ variant: 'ghost' })}>
        {t('nav.signIn')}
      </Link>
      <Link href="/get-started" className={buttonVariants({ variant: 'default' })}>
        {t('nav.getStarted')}
      </Link>
    </>
  )
}

export default function Index() {
  const t = useT()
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
            {contentLinks.map(({ href, labelKey }) => (
              <a key={href} href={href} className={buttonVariants({ variant: 'ghost' })}>
                {t(labelKey)}
              </a>
            ))}
            {client && (
              <Button
                variant="ghost"
                aria-haspopup="dialog"
                aria-expanded={!!feedbackOpen}
                onClick={() => setFeedbackOpen(true)}
              >
                {t('nav.feedback')}
              </Button>
            )}
            <LanguagePicker variant="ghost" />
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
