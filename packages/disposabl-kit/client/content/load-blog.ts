import { docsMarkdownComponents } from '../docs/DocsComponents'
import { collectBlog, resolveBlogByPath } from '../../scripts/blog-build'
import { renderMarkdown } from 'one/markdown'
import { watchFile } from 'one'

export async function loadBlogRoute(path: string, apiEnabled: boolean, hasDocs: boolean) {
  watchFile('../../blog')
  const blog = collectBlog('../..')
  const resolved = resolveBlogByPath(blog, path)
  if (!resolved.isIndex && !resolved.post) {
    throw new Response('Not Found', { status: 404 })
  }
  if (resolved.isIndex) {
    return {
      isIndex: true as const,
      index: {
        appName: blog.appName,
        posts: blog.posts.map(
          ({ body: _b, markdown: _m, filePath: _f, relPath: _r, headings: _h, ...summary }) =>
            summary,
        ),
        tags: blog.tags,
        hasDocs,
        hasOpenApi: apiEnabled,
      },
    }
  }
  const post = resolved.post!
  const rendered = await renderMarkdown(post.body, {
    components: docsMarkdownComponents,
  })
  return {
    isIndex: false as const,
    appName: blog.appName,
    hasDocs,
    hasOpenApi: apiEnabled,
    post: {
      slug: post.slug,
      href: post.href,
      mdHref: post.mdHref,
      title: post.title,
      description: post.description,
      date: post.date,
      dateLabel: post.dateLabel,
      author: post.author,
      authorRole: post.authorRole,
      tags: post.tags,
      readingTime: post.readingTime,
      cover: post.cover,
      featured: post.featured,
      headings:
        rendered.headings.length > 0
          ? rendered.headings.map((h) => ({ id: h.id, title: h.title, depth: h.level }))
          : post.headings,
      content: rendered.content,
      markdown: post.markdown,
      prev: resolved.prev,
      next: resolved.next,
    },
  }
}
