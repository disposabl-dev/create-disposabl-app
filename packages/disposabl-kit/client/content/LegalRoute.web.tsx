import { DeleteAccountPage, PrivacyPolicy, SupportPage, TermsOfUse } from "../legal/Legal.web";
import { resolveLegalPage } from "../../routes";
import type { DisposablFeatures } from "../../features";
import { usePathname } from "one";
import type { ReactNode } from "react";
import { buildBreadcrumbLd, buildWebPageLd, ogPathForRoute, toAbsoluteUrl } from "../seo/schema";
import { ContentHead } from "./Topbar.web";

const DEFAULT_LEGAL = {
  id: "privacy" as const,
  title: "Privacy Policy",
  description: "How data is collected, stored, used, and protected.",
  canonicalPath: "/legal/privacy",
};

export function LegalRoute({ features, logo }: { features: DisposablFeatures; logo: ReactNode }) {
  const { developerName, project, supportEmail, siteUrl, seo } = features;
  const pathname = usePathname();
  const page = resolveLegalPage(pathname) ?? DEFAULT_LEGAL;
  const dataRequest = pathname.includes("privacy-request") || pathname.includes("data-deletion");
  const title =
    page.id === "delete-account" && dataRequest ? "Data & Account Deletion" : page.title;
  const fullTitle = `${title} · ${project.name}`;
  const ogImage = ogPathForRoute(page.canonicalPath);
  const props = { appName: project.name, developerName, supportEmail, logo };
  return (
    <>
      <ContentHead
        title={fullTitle}
        description={page.description}
        path={page.canonicalPath}
        siteUrl={siteUrl}
        siteName={project.name}
        twitterSite={seo.twitter}
        image={ogImage}
        jsonLd={[
          buildWebPageLd({
            type: page.id === "support" ? "ContactPage" : "WebPage",
            name: fullTitle,
            description: page.description,
            url: toAbsoluteUrl(page.canonicalPath, siteUrl),
            image: toAbsoluteUrl(ogImage, siteUrl),
          }),
          buildBreadcrumbLd(
            [
              { name: project.name, path: "/" },
              { name: title, path: page.canonicalPath },
            ],
            siteUrl,
          ),
        ]}
      />
      {page.id === "terms" ? (
        <TermsOfUse {...props} />
      ) : page.id === "delete-account" ? (
        <DeleteAccountPage {...props} dataRequest={dataRequest} />
      ) : page.id === "support" ? (
        <SupportPage {...props} />
      ) : (
        <PrivacyPolicy {...props} />
      )}
    </>
  );
}
