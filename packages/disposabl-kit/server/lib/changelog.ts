import { EXT, MIME, negotiateFormat, notFound, type ContentFormat } from "./content";

export type ChangelogFormat = ContentFormat;
export const selectChangelogFormat = (accept: string | null): ChangelogFormat =>
  negotiateFormat(accept, true);

export async function resolveChangelogStaticRoute(
  base: "/changelog" | "/changelog-full",
  pathname: string,
  accept: string | null,
  serve: (
    assetPath: string,
    contentType: string,
    varyAccept: boolean,
    cors?: boolean,
  ) => Promise<Response | null>,
): Promise<Response> {
  if (pathname === `${base}.md`)
    return (await serve(`${base}.md`, MIME.markdown, false, true)) ?? notFound();
  if (pathname === `${base}.json`)
    return (await serve(`${base}.json`, MIME.json, false, true)) ?? notFound();
  if (base === "/changelog" && pathname === "/changelog/rss.xml")
    return (
      (await serve("/changelog/rss.xml", "application/rss+xml; charset=utf-8", false, true)) ??
      notFound()
    );
  if (pathname === base || pathname === `${base}/` || pathname === `${base}.html`) {
    const fmt = selectChangelogFormat(accept);
    return (
      (await serve(`${base}.${EXT[fmt]}`, MIME[fmt], true, fmt !== "html")) ??
      new Response("Page unavailable", { status: 503 })
    );
  }
  const m = pathname.startsWith(`${base}/`)
    ? /^(\d{4}-\d{2}-\d{2})(?:\.(md|json|html))?$/.exec(
        pathname.slice(base.length + 1).replace(/\/+$/, ""),
      )
    : null;
  if (!m) return notFound();
  const [, date, ext] = m;
  if (ext === "md")
    return (await serve(`${base}/${date}.md`, MIME.markdown, false, true)) ?? notFound();
  if (ext === "json")
    return (await serve(`${base}/${date}.json`, MIME.json, false, true)) ?? notFound();
  const fmt = selectChangelogFormat(accept);
  return (
    (await serve(
      fmt === "html" ? `${base}.html` : `${base}/${date}.${EXT[fmt]}`,
      MIME[fmt],
      true,
      fmt !== "html",
    )) ?? notFound()
  );
}
