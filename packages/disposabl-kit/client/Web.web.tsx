import { Head, MetaTheme, SchemeProvider, Slot } from 'one'
import { lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react'
import { hasBlog, hasDocs } from '../content.generated'
import { apiEnabled, authenticationEnabled, project } from '../features'
import { AUTH_MENU_LINK_CLASS, WebAuthMenu, WebAuthProvider } from './auth/Provider.web'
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
        className="min-h-[44px] cursor-pointer rounded-lg border-0 bg-transparent px-[15px] font-sans text-[15px] font-medium text-inherit hover:opacity-80"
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
        <MetaTheme lightColor="#faf9f6" darkColor="#0c1220" />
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
            <div className="flex flex-wrap items-center justify-center gap-2">
              {authenticationEnabled ? <WebAuthMenu /> : null}
              {hasDocs ? (
                <a href="/docs" className={AUTH_MENU_LINK_CLASS}>
                  Docs
                </a>
              ) : null}
              {hasBlog ? (
                <a href="/blog" className={AUTH_MENU_LINK_CLASS}>
                  Blog
                </a>
              ) : null}
              {apiEnabled ? (
                <a href="/openapi" className={AUTH_MENU_LINK_CLASS}>
                  API
                </a>
              ) : null}
              {feedback ? <WebFeedbackButton api={feedback} /> : null}
            </div>
          ) : undefined
        }
      />
    </>
  )
}
