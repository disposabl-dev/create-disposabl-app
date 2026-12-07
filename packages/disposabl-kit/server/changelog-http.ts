const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
  "X-Content-Type-Options": "nosniff",
} as const;

export interface ChangelogHttpDay {
  date: string;
  label: string;
  markdown: string;
}

export interface ChangelogHttpDoc {
  appName: string;
  markdown: string;
  days: readonly ChangelogHttpDay[];
}

export function selectChangelogFormat(accept: string | null): "html" | "markdown" | "json" {
  if (!accept) return "html";
  const lower = accept.toLowerCase();
  if (lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  if (lower.includes("application/json")) return "json";
  if (lower.includes("text/plain") && !lower.includes("*/*")) return "markdown";
  return "html";
}

function escapeAttr(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function decorateSpaHtml(html: string, title: string, mdHref: string): string {
  const tags = `<link rel="alternate" type="text/markdown" href="${escapeAttr(mdHref)}"><link rel="alternate" type="application/json" href="/changelog.json">`;
  const withTitle = /<title>[^<]*<\/title>/i.test(html)
    ? html.replace(/<title>[^<]*<\/title>/i, `<title>${escapeAttr(title)}</title>`)
    : html;
  return withTitle.includes("</head>") ? withTitle.replace("</head>", `${tags}</head>`) : withTitle;
}

export async function resolveChangelogResponse(
  pathname: string,
  accept: string | null,
  doc: ChangelogHttpDoc,
  readSpaIndex: () => Promise<string | null>,
): Promise<Response> {
  const send = (body: string, contentType: string, vary = false) =>
    new Response(body, { status: 200, headers: { ...CACHE_HEADERS, "Content-Type": contentType, ...(vary ? { Vary: "Accept" } : {}) } });

  if (pathname === "/changelog.md") return send(doc.markdown, "text/markdown; charset=utf-8");
  if (pathname === "/changelog.json") return send(JSON.stringify(doc, null, 2) + "\n", "application/json; charset=utf-8");

  if (pathname === "/changelog" || pathname === "/changelog/") {
    const format = selectChangelogFormat(accept);
    if (format === "markdown") return send(doc.markdown, "text/markdown; charset=utf-8", true);
    if (format === "json") return send(JSON.stringify(doc, null, 2) + "\n", "application/json; charset=utf-8", true);
    const spa = await readSpaIndex();
    if (!spa) return new Response("Unavailable", { status: 503 });
    return send(decorateSpaHtml(spa, `${doc.appName} Changelog`, "/changelog.md"), "text/html; charset=utf-8", true);
  }

  if (pathname.startsWith("/changelog/")) {
    const rest = pathname.slice("/changelog/".length).replace(/\/+$/, "");
    const mdMatch = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(rest);
    if (mdMatch) {
      const day = doc.days.find(d => d.date === mdMatch[1]);
      return day ? send(day.markdown, "text/markdown; charset=utf-8") : new Response("Not Found", { status: 404 });
    }
    if (ISO_DATE.test(rest)) {
      const day = doc.days.find(d => d.date === rest);
      if (!day) return new Response("Not Found", { status: 404 });
      const format = selectChangelogFormat(accept);
      if (format === "markdown") return send(day.markdown, "text/markdown; charset=utf-8", true);
      if (format === "json") return send(JSON.stringify(day, null, 2) + "\n", "application/json; charset=utf-8", true);
      const spa = await readSpaIndex();
      if (!spa) return new Response("Unavailable", { status: 503 });
      return send(decorateSpaHtml(spa, `${day.label} — ${doc.appName} Changelog`, `/changelog/${day.date}.md`), "text/html; charset=utf-8", true);
    }
  }

  return new Response("Not Found", { status: 404 });
}
