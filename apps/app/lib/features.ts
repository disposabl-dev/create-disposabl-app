import { resolveFeatures } from '@disposabl/kit/features'
import project from '../../../disposabl.json'

export const features = resolveFeatures(project)
export const {
  apiEnabled,
  authenticationEnabled,
  billingEnabled,
  description,
  developerName,
  keywords,
  mobileCallback,
  seo,
  siteUrl,
  supportEmail,
} = features
export { project }
