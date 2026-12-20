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
