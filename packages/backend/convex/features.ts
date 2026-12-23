import { resolveFeatures } from "@disposabl/kit/features";
import project from "../../../disposabl.json";

export const features = resolveFeatures(project);
export const {
  apiEnabled,
  authenticationEnabled,
  billingEnabled,
  developerName,
  mobileCallback,
  supportEmail,
} = features;
export { project };
