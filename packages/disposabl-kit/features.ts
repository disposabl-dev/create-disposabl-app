import project from '../../disposabl.json'

export { project }

const features: readonly string[] =
  'features' in project && Array.isArray(project.features) ? project.features : []
const platforms: readonly string[] =
  'platforms' in project && Array.isArray(project.platforms) ? project.platforms : []
export const apiEnabled = platforms.includes('api')
export const authenticationEnabled = features.includes('authentication')
export const billingEnabled = features.includes('billing')
export const mobileCallback = project.scheme.toLowerCase() + '://auth/callback'
export const developerName =
  'developerName' in project && typeof project.developerName === 'string' && project.developerName
    ? project.developerName
    : project.name
export const supportEmail =
  'supportEmail' in project && typeof project.supportEmail === 'string' && project.supportEmail
    ? project.supportEmail
    : undefined
