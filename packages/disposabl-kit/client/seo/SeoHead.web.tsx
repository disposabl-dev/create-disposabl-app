import { Head } from "one";
import {
  normalizeDescription,
  normalizeRoutePath,
  ogPathForRoute,
  serializeJsonLd,
  toAbsoluteUrl,
} from "./schema";

export type SeoAlternateLink =
  readonly [type: string, href: string] | readonly [type: string, href: string, title: string];

export interface SeoHeadProps {
  title: string;
  description?: string;
  path?: string;
  siteUrl?: string;
  siteName?: string;
  keywords?: readonly string[];
  type?: "website" | "article";
  image?: string;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
  twitterSite?: string;
  locale?: string;
  noindex?: boolean;
  publishedTime?: string;
  modifiedTime?: string;
  author?: string;
  tags?: readonly string[];
  alternates?: ReadonlyArray<SeoAlternateLink>;
  jsonLd?: Record<string, unknown> | ReadonlyArray<Record<string, unknown>>;
}

export function SeoHead({
  title,
  description,
  path,
  siteUrl,
  siteName,
  keywords,
  type = "website",
  image,
  imageAlt,
  imageWidth = 1200,
  imageHeight = 630,
  twitterSite,
  locale = "en_US",
  noindex = false,
  publishedTime,
  modifiedTime,
  author,
  tags,
  alternates,
  jsonLd,
}: SeoHeadProps) {
  const cleanDescription = normalizeDescription(description, 160);
  const normalizedPath = path ? normalizeRoutePath(path) : undefined;
  const canonical = normalizedPath ? toAbsoluteUrl(normalizedPath, siteUrl) : undefined;
  const rawImage =
    image ?? (normalizedPath && !noindex ? ogPathForRoute(normalizedPath) : undefined);
  const resolvedImage = rawImage ? toAbsoluteUrl(rawImage, siteUrl) : undefined;
  const resolvedImageAlt = imageAlt ?? title;
  const isPng = resolvedImage ? /\.png(?:[?#].*)?$/i.test(resolvedImage) : false;
  const keywordContent = keywords?.length
    ? [...new Set(keywords.map((k) => k.trim()).filter(Boolean))].join(", ")
    : undefined;
  const schemas = jsonLd ? (Array.isArray(jsonLd) ? jsonLd : [jsonLd]) : [];

  return (
    <Head>
      <title>{title}</title>
      {cleanDescription && <meta name="description" content={cleanDescription} />}
      {keywordContent && <meta name="keywords" content={keywordContent} />}
      {author && <meta name="author" content={author} />}
      {noindex ? (
        <meta name="robots" content="noindex, nofollow" />
      ) : (
        <meta
          name="robots"
          content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"
        />
      )}
      {canonical && !noindex && <link rel="canonical" href={canonical} />}

      <meta property="og:type" content={type} />
      {siteName && <meta property="og:site_name" content={siteName} />}
      <meta property="og:locale" content={locale} />
      {canonical && <meta property="og:url" content={canonical} />}
      <meta property="og:title" content={title} />
      {cleanDescription && <meta property="og:description" content={cleanDescription} />}
      {resolvedImage && (
        <>
          <meta property="og:image" content={resolvedImage} />
          {isPng && <meta property="og:image:type" content="image/png" />}
          <meta property="og:image:width" content={String(imageWidth)} />
          <meta property="og:image:height" content={String(imageHeight)} />
          <meta property="og:image:alt" content={resolvedImageAlt} />
        </>
      )}

      {type === "article" && publishedTime && (
        <meta property="article:published_time" content={publishedTime} />
      )}
      {type === "article" && modifiedTime && (
        <meta property="article:modified_time" content={modifiedTime} />
      )}
      {type === "article" &&
        tags?.map((tag) => (
          <meta key={`article-tag:${tag}`} property="article:tag" content={tag} />
        ))}

      <meta name="twitter:card" content={resolvedImage ? "summary_large_image" : "summary"} />
      {twitterSite && <meta name="twitter:site" content={twitterSite} />}
      <meta name="twitter:title" content={title} />
      {cleanDescription && <meta name="twitter:description" content={cleanDescription} />}
      {resolvedImage && (
        <>
          <meta name="twitter:image" content={resolvedImage} />
          <meta name="twitter:image:alt" content={resolvedImageAlt} />
        </>
      )}

      {alternates?.map((link) => {
        const [altType, href, altTitle] = link;
        return (
          <link
            key={`${altType}:${href}`}
            rel="alternate"
            type={altType}
            href={href}
            {...(altTitle ? { title: altTitle } : {})}
          />
        );
      })}

      {schemas.map((schema, idx) => (
        <script
          key={`json-ld-${idx}`}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(schema) }}
        />
      ))}
    </Head>
  );
}
