const SEMVER_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?$/;

export function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  const major = Number(m[1]), minor = Number(m[2]), patch = m[3] !== undefined ? Number(m[3]) : 0;
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor) && Number.isSafeInteger(patch)
    ? { major, minor, patch } : null;
}

export const formatSemver = (v) => `${v.major}.${v.minor}.${v.patch}`;
export const normalizeSemver = (raw) => { const v = parseSemver(raw); return v ? formatSemver(v) : null; };

export function compareSemver(a, b) {
  const pa = parseSemver(a), pb = parseSemver(b);
  if (!pa) throw new Error(`Invalid semantic version: ${a}`);
  if (!pb) throw new Error(`Invalid semantic version: ${b}`);
  return Math.sign(pa.major - pb.major || pa.minor - pb.minor || pa.patch - pb.patch);
}

export function maxSemver(...versions) {
  let best = null;
  for (const c of versions) {
    const n = normalizeSemver(c);
    if (n && (!best || compareSemver(n, best) > 0)) best = n;
  }
  return best ?? "1.0.0";
}

export function bumpSemver(version, bump) {
  const v = parseSemver(version);
  if (!v) throw new Error(`Invalid semantic version: ${version}`);
  return bump === "major" ? `${v.major + 1}.0.0` : bump === "minor" ? `${v.major}.${v.minor + 1}.0` : `${v.major}.${v.minor}.${v.patch + 1}`;
}

/** @param {string[]} messages @param {"major"|"minor"|"patch"|null} [fallback] @returns {"major"|"minor"|"patch"|null} */
export function classifyCommitBump(messages, fallback = "patch") {
  let hasMinor = false, hasPatch = false;
  for (const raw of messages) {
    const m = raw.trim();
    if (!m) continue;
    if (/^\w+(\([^)]+\))?!:/.test(m) || /^BREAKING[ -]CHANGE:/m.test(m)) return "major";
    if (/^feat(\([^)]+\))?:/.test(m)) hasMinor = true;
    else if (/^(fix|perf)(\([^)]+\))?:/.test(m)) hasPatch = true;
  }
  return hasMinor ? "minor" : hasPatch ? "patch" : fallback;
}
