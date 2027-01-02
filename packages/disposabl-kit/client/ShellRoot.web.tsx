import { MetaTheme, SchemeProvider, Slot } from "one";
import type { ReactNode } from "react";
import { formatAppleItunesAppContent } from "../features";

export interface RootShellProps {
  lang?: string;
  lightColor?: string;
  darkColor?: string;
  appleAppId?: string | number;
  appleAppArgument?: string;
  head?: ReactNode;
}

export function RootShell({
  lang = "en",
  lightColor = "#f8f5ef",
  darkColor = "#0b0c0e",
  appleAppId,
  appleAppArgument,
  head,
}: RootShellProps = {}) {
  const appleItunesApp = formatAppleItunesAppContent(appleAppId, appleAppArgument);
  return (
    <html lang={lang} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
        <meta name="referrer" content="no-referrer" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link
          rel="icon"
          href="/favicon-light.svg"
          type="image/svg+xml"
          media="(prefers-color-scheme: light)"
        />
        <link
          rel="icon"
          href="/favicon-dark.svg"
          type="image/svg+xml"
          media="(prefers-color-scheme: dark)"
        />
        <link rel="icon" href="/favicon.ico" sizes="48x48" />
        <link rel="icon" href="/app-icon.png" type="image/png" sizes="1024x1024" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180" />
        <link rel="manifest" href="/manifest.webmanifest" />
        {appleItunesApp && <meta name="apple-itunes-app" content={appleItunesApp} />}
        <MetaTheme lightColor={lightColor} darkColor={darkColor} />
        {head}
      </head>
      <body>
        <SchemeProvider>
          <Slot />
        </SchemeProvider>
      </body>
    </html>
  );
}
