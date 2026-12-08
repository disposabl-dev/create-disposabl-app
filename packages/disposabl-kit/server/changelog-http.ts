const CACHE_HEADERS = { "Cache-Control": "public, max-age=60, stale-while-revalidate=300", "X-Content-Type-Options": "nosniff" } as const;

export interface ChangelogHttpItem { title?: string; bullets: readonly string[]; }
export interface ChangelogHttpPlatformGroup { platform: string; label: string; items: readonly ChangelogHttpItem[]; changeCount: number; }
export interface ChangelogHttpDay { date: string; label: string; markdown: string; changeCount?: number; platforms?: readonly ChangelogHttpPlatformGroup[]; }
export interface ChangelogHttpDoc { appName: string; markdown: string; days: readonly ChangelogHttpDay[]; totalChanges?: number; platforms?: readonly { platform: string; label: string; count: number }[]; }

export function selectChangelogFormat(accept: string | null): "html" | "markdown" | "json" {
  const l = (accept ?? "").toLowerCase();
  if (!l || l.includes("text/html") || l.includes("application/xhtml+xml")) return "html";
  if (l.includes("text/markdown") || l.includes("text/x-markdown")) return "markdown";
  if (l.includes("application/json")) return "json";
  return l.includes("text/plain") && !l.includes("*/*") ? "markdown" : "html";
}

const esc = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const safeJson = (d: unknown) => JSON.stringify(d).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

function renderStaticHtml(doc: ChangelogHttpDoc, activeDay?: ChangelogHttpDay): string {
  const days = activeDay ? [activeDay] : doc.days;
  const back = activeDay ? `<p><a href="/changelog" style="color:inherit;opacity:.7;text-decoration:none;font-size:13px">&larr; All updates</a></p>` : "";
  const body = !days.length ? "<p>No updates published yet.</p>" : days.map(day => {
    const groups = (day.platforms ?? []).map(g => {
      const items = g.items.map(i => `${i.title ? `<h4 style="margin:8px 0 4px;font-size:14px;font-weight:600">${esc(i.title)}</h4>` : ""}<ul style="margin:4px 0 12px;padding-left:18px">${i.bullets.map(b => `<li style="margin:4px 0;line-height:1.55">${esc(b)}</li>`).join("")}</ul>`).join("");
      return `<section id="${esc(activeDay ? g.platform : `${day.date}-${g.platform}`)}" style="margin:14px 0"><h3 style="margin:0 0 6px;font-size:14px;font-weight:650">${esc(g.label)}</h3>${items}</section>`;
    }).join("");
    const hdr = activeDay ? "" : `<h2 style="margin:0 0 8px;font-size:16px;font-weight:650"><a href="/changelog/${esc(day.date)}" style="color:inherit;text-decoration:none">${esc(day.label)}</a></h2>`;
    return `<article data-changelog-day="${esc(day.date)}" style="padding:20px 0;border-bottom:1px solid rgba(128,128,128,.2)">${hdr}${groups}</article>`;
  }).join("");
  return `<main data-prerender="changelog" style="max-width:52rem;margin:0 auto;padding:36px 24px 64px;font-family:system-ui,sans-serif">${back}<h1 style="margin:0 0 20px;font-size:34px;font-weight:700;letter-spacing:-0.03em">${esc(activeDay ? activeDay.label : "What\u2019s new")}</h1>${body}</main>`;
}

function decorateSpa(html: string, title: string, mdHref: string, doc: ChangelogHttpDoc, activeDay?: ChangelogHttpDay): string {
  const desc = activeDay ? `${activeDay.label} updates for ${doc.appName}.` : `Latest product updates and release notes for ${doc.appName}.`;
  const tags = `<meta name="description" content="${esc(desc)}"><link rel="alternate" type="text/markdown" href="${esc(mdHref)}"><link rel="alternate" type="application/json" href="/changelog.json"><script id="disposabl-changelog-data" type="application/json">${safeJson(doc)}</script>`;
  return html
    .replace(/<title>[^<]*<\/title>/i, `<title>${esc(title)}</title>`)
    .replace("</head>", `${tags}</head>`)
    .replace(/(<div\s+id=["']exact-root["'][^>]*>)(<\/div>)/i, `$1${renderStaticHtml(doc, activeDay)}$2`);
}

export async function resolveChangelogResponse(pathname: string, accept: string | null, doc: ChangelogHttpDoc, readSpaIndex: () => Promise<string | null>): Promise<Response> {
  const send = (body: string, ct: string, vary = false) => new Response(body, { status: 200, headers: { ...CACHE_HEADERS, "Content-Type": ct, ...(vary ? { Vary: "Accept" } : {}) } });
  if (pathname === "/changelog.md") return send(doc.markdown, "text/markdown; charset=utf-8");
  if (pathname === "/changelog.json") return send(JSON.stringify(doc, null, 2) + "\n", "application/json; charset=utf-8");

  const respondDoc = async (title: string, mdHref: string, jsonPayload: unknown, markdown: string, activeDay?: ChangelogHttpDay) => {
    const fmt = selectChangelogFormat(accept);
    if (fmt === "markdown") return send(markdown, "text/markdown; charset=utf-8", true);
    if (fmt === "json") return send(JSON.stringify(jsonPayload, null, 2) + "\n", "application/json; charset=utf-8", true);
    const spa = await readSpaIndex();
    return spa ? send(decorateSpa(spa, title, mdHref, doc, activeDay), "text/html; charset=utf-8", true) : new Response("Unavailable", { status: 503 });
  };

  if (pathname === "/changelog" || pathname === "/changelog/") return respondDoc(`${doc.appName} Changelog`, "/changelog.md", doc, doc.markdown);
  if (pathname.startsWith("/changelog/")) {
    const rest = pathname.slice("/changelog/".length).replace(/\/+$/, "");
    const mdMatch = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(rest);
    if (mdMatch) {
      const day = doc.days.find(d => d.date === mdMatch[1]);
      return day ? send(day.markdown, "text/markdown; charset=utf-8") : new Response("Not Found", { status: 404 });
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(rest)) {
      const day = doc.days.find(d => d.date === rest);
      if (day) return respondDoc(`${day.label} — ${doc.appName} Changelog`, `/changelog/${day.date}.md`, day, day.markdown, day);
    }
  }
  return new Response("Not Found", { status: 404 });
}
