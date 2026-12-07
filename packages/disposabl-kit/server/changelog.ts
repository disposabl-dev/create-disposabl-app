import type { HttpRouter } from "convex/server";
import { components } from "../../backend/convex/_generated/api";
import { httpAction, type ActionCtx } from "../../backend/convex/_generated/server";
import generatedChangelog from "../../backend/changelog.generated";
import {
  isValidIsoDate,
  renderChangelogDayHtml,
  renderChangelogDayMarkdown,
  renderChangelogHtml,
  renderChangelogMarkdown,
  type ChangelogDocument,
} from "./changelog-core";

const STATIC_PREFIX = "/.disposabl/changelog";

const HTML_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "img-src 'self' https: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

type ResponseFormat = "html" | "markdown" | "json";

function responseHeaders(format: ResponseFormat, negotiate: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
    "X-Content-Type-Options": "nosniff",
  };
  if (negotiate) headers.Vary = "Accept";
  if (format === "html") {
    headers["Content-Type"] = "text/html; charset=utf-8";
    headers["Content-Security-Policy"] = HTML_CSP;
  } else if (format === "markdown") {
    headers["Content-Type"] = "text/markdown; charset=utf-8";
  } else {
    headers["Content-Type"] = "application/json; charset=utf-8";
  }
  return headers;
}

export function selectChangelogFormat(acceptHeader: string | null): ResponseFormat {
  if (!acceptHeader) return "html";
  const lower = acceptHeader.toLowerCase();
  if (lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  if (lower.includes("application/json")) return "json";
  if (lower.includes("text/plain") && !lower.includes("*/*")) return "markdown";
  return "html";
}

async function readStaticAsset(ctx: ActionCtx, assetPath: string): Promise<string | null> {
  try {
    const asset = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
      path: assetPath,
      spaFallback: false,
    });
    if (!asset?.storageUrl) return null;
    const response = await fetch(asset.storageUrl);
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

export async function resolveChangelogRequest(
  pathname: string,
  acceptHeader: string | null,
  options: {
    readStatic?: (assetPath: string) => Promise<string | null>;
    fallbackDoc?: ChangelogDocument;
  } = {},
): Promise<Response> {
  const doc = options.fallbackDoc ?? generatedChangelog;
  const readStatic = options.readStatic;

  const serve = async (
    assetPath: string,
    format: ResponseFormat,
    negotiate: boolean,
    fallbackBody: () => string,
  ): Promise<Response> => {
    const body = (readStatic ? await readStatic(assetPath) : null) ?? fallbackBody();
    return new Response(body, {
      status: 200,
      headers: responseHeaders(format, negotiate),
    });
  };

  if (pathname === "/changelog" || pathname === "/changelog/") {
    const format = selectChangelogFormat(acceptHeader);
    if (format === "markdown") {
      return serve(`${STATIC_PREFIX}/changelog.md`, "markdown", true, () => renderChangelogMarkdown(doc));
    }
    if (format === "json") {
      return serve(`${STATIC_PREFIX}/changelog.json`, "json", true, () => JSON.stringify(doc, null, 2) + "\n");
    }
    return serve(`${STATIC_PREFIX}/index.html`, "html", true, () => renderChangelogHtml(doc));
  }

  if (pathname === "/changelog.md") {
    return serve(`${STATIC_PREFIX}/changelog.md`, "markdown", false, () => renderChangelogMarkdown(doc));
  }

  if (pathname === "/changelog.json") {
    return serve(`${STATIC_PREFIX}/changelog.json`, "json", false, () => JSON.stringify(doc, null, 2) + "\n");
  }

  if (pathname.startsWith("/changelog/")) {
    const rest = pathname.slice("/changelog/".length).replace(/\/+$/, "");
    const mdMatch = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(rest);
    if (mdMatch && isValidIsoDate(mdMatch[1])) {
      const date = mdMatch[1];
      const staticText = readStatic ? await readStatic(`${STATIC_PREFIX}/days/${date}.md`) : null;
      if (staticText !== null) {
        return new Response(staticText, { status: 200, headers: responseHeaders("markdown", false) });
      }
      const day = doc.days.find(item => item.date === date);
      if (!day) return new Response("Not Found", { status: 404 });
      return new Response(renderChangelogDayMarkdown(doc, day), {
        status: 200,
        headers: responseHeaders("markdown", false),
      });
    }

    if (isValidIsoDate(rest)) {
      const date = rest;
      const format = selectChangelogFormat(acceptHeader);
      const dayIndex = doc.days.findIndex(item => item.date === date);
      if (format === "markdown") {
        const staticText = readStatic ? await readStatic(`${STATIC_PREFIX}/days/${date}.md`) : null;
        if (staticText !== null) {
          return new Response(staticText, { status: 200, headers: responseHeaders("markdown", true) });
        }
        if (dayIndex < 0) return new Response("Not Found", { status: 404 });
        return new Response(renderChangelogDayMarkdown(doc, doc.days[dayIndex]), {
          status: 200,
          headers: responseHeaders("markdown", true),
        });
      }
      if (format === "json") {
        if (dayIndex < 0) return new Response(JSON.stringify({ error: "NOT_FOUND" }), { status: 404, headers: responseHeaders("json", true) });
        return new Response(JSON.stringify(doc.days[dayIndex], null, 2) + "\n", {
          status: 200,
          headers: responseHeaders("json", true),
        });
      }
      const staticHtml = readStatic ? await readStatic(`${STATIC_PREFIX}/days/${date}.html`) : null;
      if (staticHtml !== null) {
        return new Response(staticHtml, { status: 200, headers: responseHeaders("html", true) });
      }
      if (dayIndex < 0) return new Response("Not Found", { status: 404 });
      const newer = dayIndex > 0 ? doc.days[dayIndex - 1].date : undefined;
      const older = dayIndex + 1 < doc.days.length ? doc.days[dayIndex + 1].date : undefined;
      return new Response(renderChangelogDayHtml(doc, doc.days[dayIndex], { newer, older }), {
        status: 200,
        headers: responseHeaders("html", true),
      });
    }
  }

  return new Response("Not Found", { status: 404 });
}

const changelogHandler = httpAction(async (ctx, request) => {
  const { pathname } = new URL(request.url);
  return resolveChangelogRequest(pathname, request.headers.get("Accept"), {
    readStatic: assetPath => readStaticAsset(ctx, assetPath),
  });
});

export function registerChangelog(http: HttpRouter) {
  http.route({ path: "/changelog", method: "GET", handler: changelogHandler });
  http.route({ path: "/changelog.md", method: "GET", handler: changelogHandler });
  http.route({ path: "/changelog.json", method: "GET", handler: changelogHandler });
  http.route({ pathPrefix: "/changelog/", method: "GET", handler: changelogHandler });
}
