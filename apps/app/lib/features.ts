import { resolveFeatures } from '@disposabl/kit/features'
import app from '../../../disposabl.json'

export const features = resolveFeatures(app)
export const {
  apiEnabled,
  appleAppId,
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
export { app }
