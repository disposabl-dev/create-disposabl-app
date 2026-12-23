export type DisposablProject = {
  name: string
  id: string
  scheme: string
  platforms?: readonly string[]
  features?: readonly string[]
  developerName?: string
  supportEmail?: string
  [key: string]: unknown
}

export type DisposablFeatures = {
  project: DisposablProject
  apiEnabled: boolean
  authenticationEnabled: boolean
  billingEnabled: boolean
  mobileCallback: string
  developerName: string
  supportEmail?: string
}

export function resolveFeatures(project: DisposablProject): DisposablFeatures {
  const features = Array.isArray(project.features) ? project.features : []
  const platforms = Array.isArray(project.platforms) ? project.platforms : []
  return {
    project,
    apiEnabled: platforms.includes('api'),
    authenticationEnabled: features.includes('authentication'),
    billingEnabled: features.includes('billing'),
    mobileCallback: project.scheme.toLowerCase() + '://auth/callback',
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
