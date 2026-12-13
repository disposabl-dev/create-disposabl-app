import config from '../../disposabl.json'

export function hasFeature(settings: unknown, name: 'authentication' | 'billing') {
  if (!settings || typeof settings !== 'object' || !('features' in settings)) return false
  const { features } = settings
  if (Array.isArray(features)) return features.includes(name)
  return (
    !!features &&
    typeof features === 'object' &&
    Object.hasOwn(features, name) &&
    Reflect.get(features, name) === true
  )
}

export const hasAuthentication = (settings: unknown) => hasFeature(settings, 'authentication')
export const authenticationEnabled = hasAuthentication(config)
export const billingEnabled = hasFeature(config, 'billing')
export const mobileCallback = config.scheme.toLowerCase() + '://auth/callback'
