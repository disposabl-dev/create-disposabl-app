import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { create } from "tar";

const dir = import.meta.dirname, root = join(dir, "../.."), skillsRoot = "packages/skills";
const templatePaths = [
  skillsRoot, ".changelog/.gitkeep", ".gitignore", "AGENTS.md", "package.json",
  "scripts/dev.mjs", "scripts/dev-web.mjs", "scripts/exact.mjs", "README.md", "apps/apps",
  "packages/.gitignore", "packages/package.json", "packages/bun.lock", "packages/backend", "packages/disposabl-kit", "packages/sdk",
];
const workflows = ["deploy.yml", "preview-video.yml", "production.yml", "publish-packages.yml", "submit-plugins.yml"];

const temporary = await realpath(await mkdtemp(join(tmpdir(), "exact-starter-")));
const stage = join(temporary, "template");
try {
  const shared = execFileSync("git", ["ls-files", "-z", "--", ...templatePaths], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const sources = new Map([
    ...workflows.map(w => [`.github/workflows/${w}`, join(dir, "templates", w)]),
    ["disposabl.json", join(dir, "disposabl.json")], ["CLAUDE.md", join(root, "AGENTS.md")],
  ]);
  for (const file of shared) {
    const source = join(root, file);
    if (file.startsWith(`${skillsRoot}/`)) {
      const rel = file.slice(skillsRoot.length + 1);
      sources.set(`.agents/skills/${rel}`, source); sources.set(`.claude/skills/${rel}`, source);
    } else sources.set(file, source);
  }
  const selected = new Set(sources.values()), files = [...sources.keys()].sort();
  for (const file of files) {
    const source = await realpath(sources.get(file)), dest = join(stage, file);
    if (!selected.has(source)) throw new Error(`Template file references an excluded path: ${file}`);
    if (!(await stat(source)).isFile()) throw new Error(`Template entry must be a regular file: ${file}`);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(source, dest);
  }
  await create({ cwd: stage, file: join(dir, "template.tar.gz"), gzip: true, portable: true, noMtime: true, strict: true }, files);
  await copyFile(join(root, "packages/disposabl-kit/server/platform-config.mjs"), join(dir, "platform-config.mjs"));
  await copyFile(join(root, ".github/ci/app-icon-gen.mjs"), join(dir, "app-icon-gen.mjs"));
} finally { await rm(temporary, { recursive: true, force: true }); }
