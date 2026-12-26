import { MetaTheme, SchemeProvider, Slot } from 'one'

export type RootShellProps = {
  lang?: string
  dir?: 'ltr' | 'rtl'
}

export function RootShell({ lang = 'en', dir = 'ltr' }: RootShellProps) {
  return (
    <html lang={lang} dir={dir} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
        <MetaTheme lightColor="#faf9f6" darkColor="#0c1220" />
      </head>
      <body>
        <SchemeProvider>
          <Slot />
        </SchemeProvider>
      </body>
    </html>
  )
}
