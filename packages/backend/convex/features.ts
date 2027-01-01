import { resolveFeatures } from "@disposabl/kit/features";
import app from "../../../disposabl.json";

export const features = resolveFeatures(app);
export const {
  analyticsEnabled,
  apiEnabled,
  authenticationEnabled,
  billingEnabled,
  developerName,
  mobileCallback,
  supportEmail,
} = features;
export { app };
