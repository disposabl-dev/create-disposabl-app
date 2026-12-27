import { findRepoRoot, parseListFlag, runGit } from "./_util";

const rootDir = findRepoRoot();
const SKIP_LABELS = new Set([
  "skip-changelog",
  "internal",
  "chore",
  "dependencies",
  "no-changelog",
]);
const INTERNAL_TITLE = /^(chore|ci|docs|refactor|test|build|style)(\([^)]*\))?!?:\s/i;

function getChangedFiles(baseRef: string): Array<{ status: string; path: string }> {
  for (const range of [`origin/${baseRef}...HEAD`, `${baseRef}...HEAD`, "HEAD~1...HEAD"]) {
    const res = runGit(rootDir, ["diff", "--name-status", "--no-renames", range]);
    if (res.ok) {
      return res.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const [status, ...rest] = line.split("\t");
          return { status: status ?? "", path: rest.join("\t").trim() };
        })
        .filter((e) => e.path.length > 0);
    }
  }
  return [];
}

const isUserFacingAppFile = (p: string) =>
  p.startsWith("apps/app/") &&
  !p.startsWith("apps/app/tests/") &&
  !/\/(routes\.d\.ts|package\.json|AGENTS\.md|tsconfig(\.[^/]+)?\.json)$/.test(p) &&
  !/\.(test|spec)\.[cm]?[jt]sx?$/.test(p);

const baseRef = process.env.GITHUB_BASE_REF?.trim() || process.argv[2] || "main";
const prTitle = process.env.PR_TITLE?.trim() || "";
if (parseListFlag(process.env.PR_LABELS, true).some((l) => SKIP_LABELS.has(l))) process.exit(0);
if (prTitle && INTERNAL_TITLE.test(prTitle)) process.exit(0);

const changed = getChangedFiles(baseRef);
if (
  !changed.length ||
  changed.some(
    ({ status, path: f }) =>
      !status.startsWith("D") &&
      (f === "CHANGELOG.md" ||
        (f.startsWith(".changelog/") && f.endsWith(".md") && !f.endsWith("/README.md"))),
  ) ||
  !changed.some(({ path: f }) => isUserFacingAppFile(f))
) {
  process.exit(0);
}
console.error(
  "This PR modifies user-facing app files without updating `CHANGELOG.md`.\nAdd a short plain-English update at the top of `CHANGELOG.md`,\nor add the `skip-changelog` label / use an internal PR title prefix (`chore:`, `refactor:`, `ci:`, `docs:`, `test:`).",
);
process.exit(1);
