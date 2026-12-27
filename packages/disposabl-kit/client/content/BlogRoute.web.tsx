import { BlogIndexPage, BlogPostPage } from "../blog/Blog.web";
import type { loadBlogRoute } from "./load-blog";
import { ContentHead } from "./Topbar.web";
import type { ContentRouteProps } from "./types";

export function BlogRoute({ data, appName, logo }: ContentRouteProps<typeof loadBlogRoute>) {
  if (data.isIndex) {
    return (
      <>
        <ContentHead
          title={`Blog · ${appName}`}
          description={`Stories, releases, and updates from ${appName}.`}
          links={[
            ["application/rss+xml", "/blog/rss.xml"],
            ["text/markdown", "/blog.md"],
            ["text/plain", "/llms.txt"],
          ]}
        />
        <BlogIndexPage document={data.index} logo={logo} />
      </>
    );
  }
  const { post, hasDocs, hasOpenApi } = data;
  return (
    <>
      <ContentHead
        title={`${post.title} · Blog · ${appName}`}
        description={post.description}
        links={[
          ["text/markdown", post.mdHref],
          ["application/rss+xml", "/blog/rss.xml"],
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
