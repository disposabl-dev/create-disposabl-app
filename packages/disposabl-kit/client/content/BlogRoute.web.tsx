import { BlogIndexPage, BlogPostPage } from "../blog/Blog.web";
import {
  buildBlogPostingLd,
  buildBreadcrumbLd,
  buildWebPageLd,
  ogPathForRoute,
  toAbsoluteUrl,
} from "../seo/schema";
import type { loadBlogRoute } from "./load-blog";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function BlogRoute({
  data,
  appName,
  logo,
  seo: seoOverride,
}: ContentRouteProps<typeof loadBlogRoute>) {
  const seo = seoOverride ?? ("seo" in data ? data.seo : undefined);
  const siteUrl = seo?.siteUrl;

  if (data.isIndex) {
    const title = `Blog · ${appName}`;
    const description = `Stories, releases, and updates from ${appName}.`;
    const ogImage = ogPathForRoute("/blog");
    return (
      <>
        <ContentHead
          title={title}
          description={description}
          path="/blog"
          siteUrl={siteUrl}
          siteName={appName}
          keywords={seo?.keywords}
          twitterSite={seo?.twitterSite}
          image={ogImage}
          links={[
            ["application/rss+xml", "/blog/rss.xml", `${appName} Blog RSS`],
            ["text/markdown", "/blog.md"],
            ["text/plain", "/llms.txt"],
          ]}
          jsonLd={[
            buildWebPageLd({
              type: "CollectionPage",
              name: title,
              description,
              url: toAbsoluteUrl("/blog", siteUrl),
              image: toAbsoluteUrl(ogImage, siteUrl),
            }),
            buildBreadcrumbLd(
              [
                { name: appName, path: "/" },
                { name: "Blog", path: "/blog" },
              ],
              siteUrl,
            ),
          ]}
        />
        <BlogIndexPage document={data.index} logo={logo} />
      </>
    );
  }
  const { post, hasDocs, hasOpenApi } = data;
  const title = `${post.title} · Blog · ${appName}`;
  const ogImage = post.cover || ogPathForRoute(post.href);
  const absUrl = toAbsoluteUrl(post.href, siteUrl);
  const absImage = toAbsoluteUrl(ogImage, siteUrl);

  return (
    <>
      <ContentHead
        title={title}
        description={post.description}
        path={post.href}
        siteUrl={siteUrl}
        siteName={appName}
        keywords={post.tags.length ? post.tags : seo?.keywords}
        twitterSite={seo?.twitterSite}
        type="article"
        publishedTime={post.date}
        author={post.author}
        tags={post.tags}
        image={ogImage}
        imageAlt={post.title}
        links={[
          ["text/markdown", post.mdHref],
          ["application/rss+xml", "/blog/rss.xml", `${appName} Blog RSS`],
        ]}
        jsonLd={[
          buildBlogPostingLd({
            headline: post.title,
            description: post.description,
            url: absUrl,
            image: absImage,
            datePublished: post.date,
            author: post.author,
            appName,
            keywords: post.tags,
          }),
          buildBreadcrumbLd(
            [
              { name: appName, path: "/" },
              { name: "Blog", path: "/blog" },
              { name: post.title, path: post.href },
            ],
            siteUrl,
          ),
        ]}
      />
      <BlogPostPage
        appName={appName}
        post={post}
        logo={logo}
        hasDocs={hasDocs}
        hasOpenApi={hasOpenApi}
      />
    </>
  );
}
