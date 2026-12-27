import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  drawLinkedDiagram,
  drawStateDiagram,
  explainTransitions,
  listMissingDescriptions,
  type Manifest,
} from "@convex-dev/state-machines";

const backend = process.cwd(),
  check = process.argv.includes("--check");
const machinesPath = join(backend, "convex", "machines.ts"),
  outputPath = join(backend, "docs", "diagrams.md");
const manifests = (
  (await import(pathToFileURL(machinesPath).href)) as { machines?: { manifests?: Manifest[] } }
).machines?.manifests;
if (!Array.isArray(manifests))
  throw new Error(`Expected ${machinesPath} to export \`machines\` from defineMachines().`);

const missing = listMissingDescriptions(manifests);
if (missing.length) {
  console.error(
    "Missing state machine descriptions:\n" + missing.map((i) => `  - ${i}`).join("\n"),
  );
  process.exit(1);
}

const sections = [
  "# State Machine Diagrams",
  "",
  "Generated from `convex/machines.ts` by `bun run diagrams`. Do not edit by hand.",
  "",
];
if (manifests.length > 1)
  sections.push("## Overview", "", "```mermaid", drawLinkedDiagram(manifests).trimEnd(), "```", "");
for (const m of manifests) {
  sections.push(
    `## ${m.name}`,
    "",
    ...(m.description ? [m.description, ""] : []),
    "```mermaid",
    drawStateDiagram(m, manifests).trimEnd(),
    "```",
    "",
    explainTransitions(m).trimEnd(),
    "",
  );
}
const rendered = sections.join("\n").trimEnd() + "\n";
const label = `${manifests.length} machine${manifests.length === 1 ? "" : "s"}`;

if (check) {
  let current = "";
  try {
    current = readFileSync(outputPath, "utf8");
  } catch {
    console.error(`Missing ${outputPath}. Run \`bun run diagrams\` in packages/backend.`);
    process.exit(1);
  }
  if (current !== rendered) {
    console.error(`${outputPath} is out of date. Run \`bun run diagrams\` in packages/backend.`);
    process.exit(1);
  }
  console.log(`State machine diagrams up to date (${label}).`);
} else {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, rendered);
  console.log(`Wrote ${outputPath} (${label}).`);
}
