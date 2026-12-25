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

  const bySlug = new Map<string, ResolvedUiSource>();
  const errors: string[] = [];

  for (const entry of entries) {
    let normalized: { slug: string; target: string };
    try {
      normalized = normalizeUiTarget(entry.rawTarget);
    } catch (err) {
      errors.push(`MCP tool "${entry.toolName}": ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const validationErrors = validateMcpUiTarget({
      appDir,
      rawTarget: entry.rawTarget,
      exportName: entry.exportName,
    });
    if (validationErrors.length > 0) {
      for (const msg of validationErrors) errors.push(`MCP tool "${entry.toolName}": ${msg}`);
      continue;
    }

    const resolved = resolveMcpUiFile(appDir, normalized.target, normalized.slug);
    if (!resolved) continue;

    const existing = bySlug.get(normalized.slug);
    if (existing) {
      if (entry.title) existing.title = entry.title;
      if (entry.exportName) existing.exportName = entry.exportName;
      if (entry.kind === "query" && entry.toolName.endsWith("_list")) existing.primaryTool = entry.toolName;
    } else {
      bySlug.set(normalized.slug, {
        slug: normalized.slug,
        target: normalized.target,
        filePath: resolved.filePath,
        mode: resolved.mode,
        defaultExportHint: basename(resolved.filePath).replace(/(\.web)?\.tsx?$/i, ""),
        ...(entry.exportName ? { exportName: entry.exportName } : {}),
        ...(entry.title ? { title: entry.title } : {}),
        primaryTool: entry.toolName,
      });
    }
  }

  return { sources: [...bySlug.values()], errors };
}

export function collectMcpUiSources(
  backendDir: string,
  modules: Record<string, Record<string, unknown>>,
): { sources: ResolvedUiSource[]; errors: string[] } {
  const entries: RawUiEntry[] = [];
  for (const [module, exports] of Object.entries(modules)) {
    for (const [exportName, fn] of Object.entries(exports)) {
      if (!fn || (typeof fn !== "object" && typeof fn !== "function")) continue;
      const def = exposed.get(fn as object);
      if (!def?.platforms || !def.ui) continue;
      if (def.platforms !== true && def.platforms.mcp !== true) continue;

      const config = typeof def.ui === "string" ? { component: def.ui } : def.ui;
      const path = [module.replace(/(^|\/)internal$/, ""), exportName].filter(Boolean).join("/");
      entries.push({
        toolName: path.replaceAll("/", "_"),
        kind: def.kind,
        rawTarget: config.component ?? config.resource ?? "",
        exportName: config.export,
        title: config.title,
      });
    }
  }
  return resolveUiEntries(backendDir, entries);
}

export function collectMcpUiSourcesFromSpec(
  backendDir: string,
  spec: Pick<PlatformSpec, "operations">,
): { sources: ResolvedUiSource[]; errors: string[] } {
  const entries: RawUiEntry[] = [];
  for (const op of spec.operations) {
    if (!op.platforms.mcp || !op.ui) continue;
    entries.push({
      toolName: op.name,
      kind: op.kind,
      rawTarget: op.ui.target,
      exportName: op.ui.exportName,
      title: op.ui.title,
    });
  }
  return resolveUiEntries(backendDir, entries);
}

export function verifyMcpUiEntries(
  backendDir: string,
  modules: Record<string, Record<string, unknown>>,
): string[] {
  return collectMcpUiSources(backendDir, modules).errors;
}
