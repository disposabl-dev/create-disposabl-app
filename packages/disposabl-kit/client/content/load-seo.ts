import { resolveSiteUrl } from "../../features";
import { readProjectManifest } from "../../scripts/_util";

export interface RouteSeoMeta {
  siteUrl?: string;
  twitterSite?: string;
  keywords?: readonly string[];
}

export function loadRouteSeoMeta(rootDir = "../.."): RouteSeoMeta {
  const manifest = readProjectManifest(rootDir);
  const siteUrl = resolveSiteUrl(manifest);
  const twitterSite =
    typeof manifest.seo?.twitter === "string" && manifest.seo.twitter.trim()
      ? manifest.seo.twitter.trim()
      : undefined;
  const rawKeywords = manifest.seo?.keywords ?? manifest.keywords;
  const keywords = Array.isArray(rawKeywords)
    ? rawKeywords.filter((k): k is string => typeof k === "string" && k.trim().length > 0)
    : undefined;
  return {
    ...(siteUrl ? { siteUrl } : {}),
    ...(twitterSite ? { twitterSite } : {}),
    ...(keywords?.length ? { keywords } : {}),
  };
}
