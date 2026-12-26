import { getLocaleDirection, resolveLocales } from './i18n'

export type DisposablProject = {
  name: string
  id: string
  androidId?: string
  macosId?: string
  version?: string
  scheme: string
  locales?: readonly string[]
  platforms?: readonly string[]
  features?: readonly string[]
  developerName?: string
  supportEmail?: string
  [key: string]: unknown
}

export type DisposablFeatures = {
  project: DisposablProject
  locales: string[]
  defaultLocale: string
  hasRtlLocale: boolean
  apiEnabled: boolean
  paymentsEnabled: boolean
  authenticationEnabled: boolean
  billingEnabled: boolean
  mobileCallback: string
  iosBundleId: string
  androidApplicationId: string
  macosBundleId: string
  appVersion: string
  developerName: string
  supportEmail?: string
}

export function resolveFeatures(project: DisposablProject): DisposablFeatures {
  const features = Array.isArray(project.features) ? project.features : []
  const platforms = Array.isArray(project.platforms) ? project.platforms : []
  const locales = resolveLocales(project.locales)
  const paymentsEnabled = features.includes('payments')
  return {
    project,
    locales,
    defaultLocale: locales[0],
    hasRtlLocale: locales.some((locale) => getLocaleDirection(locale) === 'rtl'),
    apiEnabled: platforms.includes('api'),
    paymentsEnabled,
    authenticationEnabled: paymentsEnabled || features.includes('authentication'),
    billingEnabled: paymentsEnabled || features.includes('billing'),
    mobileCallback: project.scheme.toLowerCase() + '://auth/callback',
    iosBundleId: project.id,
    androidApplicationId:
      typeof project.androidId === 'string' && project.androidId ? project.androidId : project.id,
    macosBundleId:
      typeof project.macosId === 'string' && project.macosId ? project.macosId : project.id,
    appVersion:
      typeof project.version === 'string' && project.version ? project.version : '1.0.0',
    developerName:
      typeof project.developerName === 'string' && project.developerName
        ? project.developerName
        : project.name,
    supportEmail:
      typeof project.supportEmail === 'string' && project.supportEmail
        ? project.supportEmail
        : undefined,
  }
}
