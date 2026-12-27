import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const semverUrl = new URL("./scripts/semver.mjs", import.meta.url);
const { bumpSemver, classifyCommitBump } = existsSync(semverUrl)
  ? await import(semverUrl.href)
  : {
      classifyCommitBump: (msgs) =>
        msgs.some((m) => /^\w+(\([^)]+\))?!:/.test(m) || /^BREAKING[ -]CHANGE:/m.test(m))
          ? "major"
          : msgs.some((m) => /^feat(\([^)]+\))?:/.test(m))
            ? "minor"
            : "patch",
      bumpSemver: (ver, bump) => {
        const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(ver);
        if (!m) throw new Error(`Invalid SemVer version: ${ver}`);
        const [maj, min, pat] = m.slice(1).map(Number);
        return bump === "major" ? `${maj + 1}.0.0` : bump === "minor" ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
      },
    };

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const gitOk = (...args) => {
  try { execFileSync("git", args, { stdio: "ignore" }); return true; } catch { return false; }
};
const raw = readFileSync(0, "utf8").trim();
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const writeMeta = (version, gitHead) => writeFileSync("package.json", JSON.stringify({ ...pkg, version, gitHead }, null, 2) + "\n");

const head = run("git", "rev-parse", "HEAD");
const parsed = raw ? JSON.parse(raw) : {};
const publishedVersion = typeof parsed.version === "string" && parsed.version ? parsed.version : undefined;
const gitHead = typeof parsed.gitHead === "string" && parsed.gitHead ? parsed.gitHead : undefined;

if (!publishedVersion) { writeMeta(pkg.version, head); console.log(`v${pkg.version}`); process.exit(0); }
if (gitHead === head) process.exit(0);

const range = gitHead && gitOk("cat-file", "-e", `${gitHead}^{commit}`) && gitOk("merge-base", "--is-ancestor", gitHead, "HEAD")
  ? [`${gitHead}..HEAD`]
  : gitOk("cat-file", "-e", "HEAD~1^{commit}") ? ["HEAD~1..HEAD"] : ["-n", "1"];

const messages = run("git", "log", "-z", "--format=%B", ...range, "--", ".").split("\0").filter(Boolean);
if (!messages.length) process.exit(0);

const nextVersion = bumpSemver(publishedVersion, classifyCommitBump(messages));
writeMeta(nextVersion, head);
console.log(`v${nextVersion}`);
