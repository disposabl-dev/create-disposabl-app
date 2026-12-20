import { Head, MetaTheme, SchemeProvider, Slot } from 'one'
import { lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react'
import { hasBlog, hasDocs } from '../content.generated'
import { apiEnabled, authenticationEnabled, project } from '../features'
import { WebAuthMenu, WebAuthProvider } from './auth/Provider.web'
import type { AuthApi } from './auth/client'
import type { FeedbackApi } from './feedback/Feedback'

const LazyFeedbackDialog = lazy(() =>
  import('./feedback/Feedback').then((m) => ({ default: m.FeedbackDialog })),
)

function WebFeedbackButton({ api }: { api: FeedbackApi }) {
  const [mounted, setMounted] = useState(false)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="feedback-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setMounted(true)
          setOpen(true)
        }}
      >
        Feedback
      </button>
      {mounted ? (
        <Suspense fallback={null}>
          <LazyFeedbackDialog api={api} open={open} onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  )
}

export function WebLayout({ auth }: { auth: AuthApi }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
        <MetaTheme lightColor="#f8f7f5" darkColor="#000000" />
      </head>
      <body>
        <SchemeProvider>
          <WebAuthProvider api={auth}>
            <Slot />
          </WebAuthProvider>
        </SchemeProvider>
      </body>
    </html>
  )
}

export function WebHomePage({
  home: Home,
  feedback,
}: {
  home: ComponentType<{ actions?: ReactNode }>
  feedback?: FeedbackApi
}) {
  return (
    <>
      <Head>
        <title>{project.name}</title>
      </Head>
      <Home
        actions={
          authenticationEnabled || feedback || hasDocs || hasBlog || apiEnabled ? (
            <div className="auth-menu">
              {authenticationEnabled ? <WebAuthMenu /> : null}
              {hasDocs ? <a href="/docs">Docs</a> : null}
              {hasBlog ? <a href="/blog">Blog</a> : null}
              {apiEnabled ? <a href="/openapi">API</a> : null}
              {feedback ? <WebFeedbackButton api={feedback} /> : null}
            </div>
          ) : undefined
        }
      />
    </>
  )
}
