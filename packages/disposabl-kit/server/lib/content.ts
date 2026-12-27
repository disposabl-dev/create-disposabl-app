export type StaticAssetServe = (
  assetPath: string,
  contentType: string,
  opts?: { varyAccept?: boolean; cors?: boolean },
) => Promise<Response | null>;
export type ContentFormat = "html" | "markdown" | "json";

const SAFE_SLUG = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
export const MIME: Record<ContentFormat, string> = {
  html: "text/html; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
};
export const EXT: Record<ContentFormat, string> = { html: "html", markdown: "md", json: "json" };
export const notFound = () => new Response("Not Found", { status: 404 });

export function negotiateFormat(accept: string | null, allowJson: boolean): ContentFormat {
  const lower = (accept ?? "").toLowerCase();
  if (!lower || lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (allowJson && (lower.includes("application/json") || lower.includes("application/vnd.oai.openapi+json"))) return "json";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  return lower.includes("text/plain") && !lower.includes("*/*") ? "markdown" : "html";
}

const serveOr404 = async (serve: StaticAssetServe, path: string, type: string, opts?: { varyAccept?: boolean; cors?: boolean }) =>
  (await serve(path, type, opts)) ?? notFound();

export function resolveOpenApiStaticRoute(pathname: string, accept: string | null, serve: StaticAssetServe): Promise<Response> {
  const clean = pathname.replace(/\/+$/, "") || "/openapi";
  const exact: Record<string, [string, { cors?: boolean }?]> = {
    "/openapi.json": [MIME.json, { cors: true }],
    "/openapi.md": [MIME.markdown, { cors: true }],
    "/openapi.html": [MIME.html],
  };
  if (Object.hasOwn(exact, clean)) return serveOr404(serve, clean, exact[clean][0], exact[clean][1]);
  if (clean !== "/openapi") return Promise.resolve(notFound());
  const fmt = negotiateFormat(accept, true);
  return serveOr404(serve, `/openapi.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt !== "html" });
}

export function resolveSectionStaticRoute(base: "/docs" | "/blog", pathname: string, accept: string | null, serve: StaticAssetServe): Promise<Response> {
  const clean = pathname.replace(/\/+$/, "") || base;
  const isBlog = base === "/blog";
  const exact: Record<string, [string, { cors?: boolean }?]> = {
    [`${base}.md`]: [MIME.markdown, { cors: true }],
    [`${base}.html`]: [MIME.html],
    ...(isBlog
      ? { "/blog/rss.xml": ["application/rss+xml; charset=utf-8", { cors: true }], "/blog.json": [MIME.json, { cors: true }] }
      : { "/docs/search-index.json": [MIME.json, { cors: true }] }),
  };
  if (Object.hasOwn(exact, clean)) return serveOr404(serve, clean, exact[clean][0], exact[clean][1]);
  if (clean === base) {
    const fmt = negotiateFormat(accept, isBlog);
    return serveOr404(serve, `${base}.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt !== "html" });
  }
  const prefix = `${base}/`;
  const rest = clean.startsWith(prefix) ? clean.slice(prefix.length) : "";
  if (!rest || rest.includes("..") || !SAFE_SLUG.test(rest)) return Promise.resolve(notFound());
  if (rest.endsWith(".md")) return serveOr404(serve, `${prefix}${rest}`, MIME.markdown, { cors: true });
  if (rest.endsWith(".html")) return serveOr404(serve, `${prefix}${rest}`, MIME.html);
  const fmt = negotiateFormat(accept, false);
  return serveOr404(serve, `${prefix}${rest}.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt === "markdown" });
}

export const resolveDocsStaticRoute = (pathname: string, accept: string | null, serve: StaticAssetServe) =>
  resolveSectionStaticRoute("/docs", pathname, accept, serve);
export const resolveBlogStaticRoute = (pathname: string, accept: string | null, serve: StaticAssetServe) =>
  resolveSectionStaticRoute("/blog", pathname, accept, serve);
