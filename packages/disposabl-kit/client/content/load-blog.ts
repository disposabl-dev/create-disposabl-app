import { docsMarkdownComponents } from "../docs/DocsComponents";
import { collectBlog, resolveBlogByPath } from "../../scripts/blog-build";
import { renderMarkdown } from "one/markdown";
import { watchFile } from "one";
import { loadRouteSeoMeta } from "./load-seo";

const toSummary = <
  T extends {
    body: unknown;
    markdown: unknown;
    filePath: unknown;
    relPath: unknown;
    headings: unknown;
  },
>({
  body: _b,
  markdown: _m,
  filePath: _f,
  relPath: _r,
  headings: _h,
  ...summary
}: T) => summary;

export async function loadBlogRoute(path: string, apiEnabled: boolean, hasDocs: boolean) {
  watchFile("../../blog");
  const blog = collectBlog("../..");
  const resolved = resolveBlogByPath(blog, path);
  const seo = loadRouteSeoMeta("../..");
  if (!resolved.isIndex && !resolved.post) throw new Response("Not Found", { status: 404 });
  if (resolved.isIndex) {
    return {
      isIndex: true as const,
      seo,
      index: {
        appName: blog.appName,
        posts: blog.posts.map(toSummary),
        tags: blog.tags,
        hasDocs,
        hasOpenApi: apiEnabled,
      },
    };
  }
  const post = resolved.post!;
  const rendered = await renderMarkdown(post.body, { components: docsMarkdownComponents });
  return {
    isIndex: false as const,
    seo,
    appName: blog.appName,
    hasDocs,
    hasOpenApi: apiEnabled,
    post: {
      ...toSummary(post),
      headings: rendered.headings.length
        ? rendered.headings.map((h) => ({ id: h.id, title: h.title, depth: h.level }))
        : post.headings,
      content: rendered.content,
      markdown: post.markdown,
      prev: resolved.prev,
      next: resolved.next,
    },
  };
}
