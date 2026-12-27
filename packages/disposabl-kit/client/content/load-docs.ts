import { docsMarkdownComponents } from "../docs/DocsComponents";
import { collectDocs, resolveDocByPath } from "../../scripts/docs-build";
import { renderMarkdown } from "one/markdown";
import { watchFile } from "one";

export async function loadDocsRoute(path: string, apiEnabled: boolean) {
  watchFile("../../docs");
  const docs = collectDocs("../..");
  const { page, prev, next } = resolveDocByPath(docs, path);
  if (!page) throw new Response("Not Found", { status: 404 });
  const rendered = await renderMarkdown(page.body, { components: docsMarkdownComponents });
  const {
    slug,
    href,
    mdHref,
    title,
    description,
    sectionTitle: section,
    badge,
    headings,
    markdown,
  } = page;
  return {
    site: {
      appName: docs.appName,
      sections: docs.sections,
      hasOpenApi: apiEnabled,
      totalPages: docs.pages.length,
    },
    page: {
      slug,
      href,
      mdHref,
      title,
      description,
      section,
      badge,
      headings: rendered.headings.length
        ? rendered.headings.map((h) => ({ id: h.id, title: h.title, depth: h.level }))
        : headings,
      content: rendered.content,
      markdown,
      prev,
      next,
    },
    searchIndex: docs.searchIndex,
  };
}
