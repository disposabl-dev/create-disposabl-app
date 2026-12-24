import { BlogIndexPage, BlogPostPage } from '../blog/Blog.web'
import type { loadBlogRoute } from './load-blog'
import { Head } from 'one'
import type { ContentRouteProps } from './types'

export function BlogRoute({ data, appName, logo }: ContentRouteProps<typeof loadBlogRoute>) {
  if (data.isIndex) {
    return (
      <>
        <Head>
          <title>{`Blog · ${appName}`}</title>
          <meta name="description" content={`Stories, releases, and updates from ${appName}.`} />
          <link rel="alternate" type="application/rss+xml" href="/blog/rss.xml" />
          <link rel="alternate" type="text/markdown" href="/blog.md" />
          <link rel="alternate" type="text/plain" href="/llms.txt" />
        </Head>
        <BlogIndexPage document={data.index} logo={logo} />
      </>
    )
  }
  const { post, hasDocs, hasOpenApi } = data
  return (
    <>
      <Head>
        <title>{`${post.title} · Blog · ${appName}`}</title>
        <meta name="description" content={post.description} />
        <link rel="alternate" type="text/markdown" href={post.mdHref} />
        <link rel="alternate" type="application/rss+xml" href="/blog/rss.xml" />
      </Head>
      <BlogPostPage
        appName={appName}
        post={post}
        logo={logo}
        hasDocs={hasDocs}
        hasOpenApi={hasOpenApi}
      />
    </>
  )
}
