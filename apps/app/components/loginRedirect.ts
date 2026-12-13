export function loginForConsent(requestId: string) {
  const redirectTo = `/connect?request=${encodeURIComponent(requestId)}`
  return `/login?redirectTo=${encodeURIComponent(redirectTo)}`
}

// Only return to a local consent request with an opaque, URL-safe MCP request ID.
export function afterLogin(redirectTo: string | null) {
  return redirectTo && /^\/connect\?request=[A-Za-z0-9_-]+$/.test(redirectTo) ? redirectTo : '/'
}
