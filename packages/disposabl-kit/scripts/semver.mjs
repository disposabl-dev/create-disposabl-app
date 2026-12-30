import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bumpSemver, classifyCommitBump } from "./_semver.mjs";

export * from "./_semver.mjs";

const isCliEntrypoint = (() => {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(selfPath);
  } catch {
    return resolve(process.argv[1]) === selfPath;
  }
})();

// CLI mode: bump package.json version from `npm view <pkg>@latest --json` on stdin.
if (isCliEntrypoint) {
  const args = process.argv.slice(2),
    paths = [];
  let legacyVersion = null,
    allowUnrelated = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--legacy-version") legacyVersion = args[++i] ?? null;
    else if (args[i] === "--allow-unrelated") allowUnrelated = true;
    else if (args[i] === "--paths") {
      paths.push(...args.slice(i + 1));
      break;
    }
  }
  const run = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
  const gitOk = (...a) => spawnSync("git", a, { stdio: "ignore" }).status === 0;
  const isAncestor = (c) =>
    Boolean(c) &&
    gitOk("cat-file", "-e", `${c}^{commit}`) &&
    gitOk("merge-base", "--is-ancestor", c, "HEAD");
  const raw = readFileSync(0, "utf8").trim(),
    published = raw ? JSON.parse(raw) : null;
  const version = published?.version || undefined,
    gitHead = published?.gitHead || undefined,
    head = run("rev-parse", "HEAD");
  let bump = null;
  if (!version) bump = "initial";
  else if ((legacyVersion && version === legacyVersion) || (allowUnrelated && !isAncestor(gitHead)))
    bump = "major";
  else if (gitHead !== head) {
    const range = isAncestor(gitHead)
      ? [`${gitHead}..HEAD`]
      : gitOk("cat-file", "-e", "HEAD~1^{commit}")
        ? ["HEAD~1..HEAD"]
        : ["-n", "1"];
    const messages = run(
      "log",
      "-z",
      "--format=%B",
      ...range,
      ...(paths.length ? ["--", ...paths] : []),
    )
      .split("\0")
      .filter(Boolean);
    if (messages.length) bump = classifyCommitBump(messages);
  }
  if (bump) {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const next = bump === "initial" ? pkg.version : bumpSemver(version, bump);
    writeFileSync(
      "package.json",
      JSON.stringify({ ...pkg, version: next, gitHead: head }, null, 2) + "\n",
    );
    console.log(`v${next}`);
  }
}
