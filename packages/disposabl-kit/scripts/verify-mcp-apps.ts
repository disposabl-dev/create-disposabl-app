import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { resolveMcpUiFile, validateMcpUiTarget } from "../eslint-mcp-ui.mjs";
import { exposed } from "../server/lib/functions";
import { normalizeUiTarget } from "../server/lib/mcpApps";
import type { PlatformSpec } from "./platform-contract";

export { resolveMcpUiFile };

export type ResolvedUiSource = {
  slug: string;
  target: string;
  filePath: string;
  mode: "auto-component" | "custom-entry";
  defaultExportHint: string;
  exportName?: string;
  title?: string;
  primaryTool: string;
};
type RawUiEntry = {
  toolName: string;
  kind: string;
  rawTarget: string;
  exportName?: string;
  title?: string;
};

function resolveUiEntries(
  backendDir: string,
  entries: readonly RawUiEntry[],
): { sources: ResolvedUiSource[]; errors: string[] } {
  const appDir = resolve(backendDir, "../../apps/app");
  if (!existsSync(appDir)) return { sources: [], errors: [] };
  const bySlug = new Map<string, ResolvedUiSource>(),
    errors: string[] = [];
  for (const e of entries) {
    let norm: { slug: string; target: string };
    try {
      norm = normalizeUiTarget(e.rawTarget);
    } catch (err) {
      errors.push(`MCP tool "${e.toolName}": ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const errs = validateMcpUiTarget({ appDir, rawTarget: e.rawTarget, exportName: e.exportName });
    if (errs.length) {
      errors.push(...errs.map((m) => `MCP tool "${e.toolName}": ${m}`));
      continue;
    }
    const resolved = resolveMcpUiFile(appDir, norm.target, norm.slug);
    if (!resolved) continue;
    const existing = bySlug.get(norm.slug);
    if (existing) {
      if (e.title) existing.title = e.title;
      if (e.exportName) existing.exportName = e.exportName;
      if (e.kind === "query" && e.toolName.endsWith("_list")) existing.primaryTool = e.toolName;
    } else {
      bySlug.set(norm.slug, {
        slug: norm.slug,
        target: norm.target,
        filePath: resolved.filePath,
        mode: resolved.mode,
        defaultExportHint: basename(resolved.filePath).replace(/(\.web)?\.tsx?$/i, ""),
        ...(e.exportName ? { exportName: e.exportName } : {}),
        ...(e.title ? { title: e.title } : {}),
        primaryTool: e.toolName,
      });
    }
  }
  return { sources: [...bySlug.values()], errors };
}

export function collectMcpUiSources(
  backendDir: string,
  modules: Record<string, Record<string, unknown>>,
) {
  const entries: RawUiEntry[] = [];
  for (const [mod, exports] of Object.entries(modules)) {
    for (const [exportName, fn] of Object.entries(exports)) {
      const def =
        fn && (typeof fn === "object" || typeof fn === "function")
          ? exposed.get(fn as object)
          : undefined;
      if (!def?.platforms || !def.ui || (def.platforms !== true && def.platforms.mcp !== true))
        continue;
      const cfg = typeof def.ui === "string" ? { component: def.ui } : def.ui;
      const path = [mod.replace(/(^|\/)internal$/, ""), exportName].filter(Boolean).join("/");
      entries.push({
        toolName: path.replaceAll("/", "_"),
        kind: def.kind,
        rawTarget: cfg.component ?? cfg.resource ?? "",
        exportName: cfg.export,
        title: cfg.title,
      });
    }
  }
  return resolveUiEntries(backendDir, entries);
}

export const collectMcpUiSourcesFromSpec = (
  backendDir: string,
  spec: Pick<PlatformSpec, "operations">,
) =>
  resolveUiEntries(
    backendDir,
    spec.operations.flatMap((op) =>
      op.platforms.mcp && op.ui
        ? [
            {
              toolName: op.name,
              kind: op.kind,
              rawTarget: op.ui.target,
              exportName: op.ui.exportName,
              title: op.ui.title,
            },
          ]
        : [],
    ),
  );

export const verifyMcpUiEntries = (
  backendDir: string,
  modules: Record<string, Record<string, unknown>>,
): string[] => collectMcpUiSources(backendDir, modules).errors;
