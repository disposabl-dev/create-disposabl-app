export type StoreCompliancePageId = 'privacy' | 'terms' | 'delete-account' | 'support'

export interface StoreCompliancePageSpec {
  id: StoreCompliancePageId
  title: string
  description: string
  canonicalPath: string
  aliases: readonly string[]
  storeFields: readonly string[]
}

export type RouteFeatures = {
  apiEnabled: boolean
  authenticationEnabled: boolean
}

/**
 * Canonical store-compliance URL schema shared across One's static export,
 * Convex's HTTP router, generated apps, App Store Connect, and Google Play Console.
 * Every canonical path and alias returns HTTP 200 without authentication so store
 * crawlers and users never hit 404s.
 */
export const storeCompliancePages: readonly StoreCompliancePageSpec[] = [
  {
    id: 'privacy',
    title: 'Privacy Policy',
    description: 'How data is collected, stored, used, and protected.',
    canonicalPath: '/legal/privacy',
    aliases: ['/privacy', '/privacy-policy'],
    storeFields: ['apple.privacyPolicyUrl', 'play.privacyPolicyUrl'],
  },
  {
    id: 'terms',
    title: 'Terms of Use',
    description: 'Terms governing use of the app, accounts, subscriptions, and content.',
    canonicalPath: '/legal/terms-of-use',
    aliases: ['/legal/terms', '/terms', '/terms-of-use', '/terms-of-service'],
    storeFields: ['apple.termsOfUseUrl', 'play.termsOfUseUrl'],
  },
  {
    id: 'delete-account',
    title: 'Delete Account & Data',
    description: 'Step-by-step instructions to permanently delete your account and associated data.',
    canonicalPath: '/legal/delete-account',
    aliases: [
      '/delete-account',
      '/account-deletion',
      '/account/delete',
      '/legal/privacy-request',
      '/privacy-request',
      '/legal/data-deletion',
      '/data-deletion',
    ],
    storeFields: ['play.accountDeletionUrl', 'play.dataDeletionUrl', 'apple.accountDeletionNote'],
  },
  {
    id: 'support',
    title: 'Support',
    description: 'Get help with your account, subscriptions, privacy requests, and feedback.',
    canonicalPath: '/legal/support',
    aliases: ['/support', '/help', '/contact'],
    storeFields: ['apple.supportUrl', 'apple.marketingUrl', 'play.contactWebsite'],
  },
] as const

// Shared by One's static export and Convex's HTTP router.
export const signupPaths = ['/sign-up', '/signup', '/get-started']
export const emailFlowPaths = ['/validate-email', '/reset-password', '/confirm-email-change']
export const changelogPaths = ['/changelog', '/changelog-full']
export const legalPaths = storeCompliancePages.flatMap((page) => [
  page.canonicalPath,
  ...page.aliases,
])

export function getAccountPaths(
  features: Pick<RouteFeatures, 'authenticationEnabled'>,
  extraPaths: readonly string[] = [],
): string[] {
  return features.authenticationEnabled
    ? [...signupPaths, '/sign-in', '/signin', '/login', '/device', '/connect', ...extraPaths]
    : []
}

export function getOpenApiPaths(features: Pick<RouteFeatures, 'apiEnabled'>): string[] {
  return features.apiEnabled ? ['/openapi'] : []
}

export function getWebPaths(
  features: RouteFeatures,
  extraAccountPaths: readonly string[] = [],
): string[] {
  return [
    ...getAccountPaths(features, extraAccountPaths),
    ...changelogPaths,
    ...legalPaths,
    ...getOpenApiPaths(features),
  ]
}

export function resolveLegalPage(pathname: string): StoreCompliancePageSpec | undefined {
  const clean = pathname.replace(/\.html$/i, '').replace(/\/+$/, '') || '/'
  return storeCompliancePages.find(
    (page) => page.canonicalPath === clean || page.aliases.includes(clean),
  )
}

export function buildStoreComplianceUrls(origin: string): Record<StoreCompliancePageId, string> {
  const base = origin.replace(/\/+$/, '')
  return {
    privacy: `${base}/legal/privacy`,
    terms: `${base}/legal/terms-of-use`,
    'delete-account': `${base}/legal/delete-account`,
    support: `${base}/legal/support`,
  }
}
