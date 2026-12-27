const SEMVER_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw) {
  const m = typeof raw === "string" ? SEMVER_RE.exec(raw.trim()) : null;
  if (!m) return null;
  const major = Number(m[1]),
    minor = Number(m[2]),
    patch = m[3] !== undefined ? Number(m[3]) : 0;
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor) && Number.isSafeInteger(patch)
    ? { major, minor, patch }
    : null;
}

const parsePre = (raw) =>
  (typeof raw === "string" ? SEMVER_RE.exec(raw.trim())?.[4]?.split(".") : null) ?? [];
export const formatSemver = (v) => `${v.major}.${v.minor}.${v.patch}`;
export const normalizeSemver = (raw) => {
  const v = parseSemver(raw);
  return v ? formatSemver(v) : null;
};

export function compareSemver(a, b) {
  const pa = parseSemver(a),
    pb = parseSemver(b);
  if (!pa) throw new Error(`Invalid semantic version: ${a}`);
  if (!pb) throw new Error(`Invalid semantic version: ${b}`);
  const core = Math.sign(pa.major - pb.major || pa.minor - pb.minor || pa.patch - pb.patch);
  if (core !== 0) return core;
  const la = parsePre(a),
    lb = parsePre(b);
  if (!la.length || !lb.length) return la.length === lb.length ? 0 : la.length ? -1 : 1;
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    const x = la[i],
      y = lb[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x) ? +x : null,
      yn = /^\d+$/.test(y) ? +y : null;
    if (xn !== null && yn !== null) {
      if (xn !== yn) return xn > yn ? 1 : -1;
    } else if (xn !== null || yn !== null) return xn !== null ? -1 : 1;
    else if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function maxSemver(...versions) {
  return (
    versions.reduce((best, c) => {
      const n = normalizeSemver(c);
      return n && (!best || compareSemver(n, best) > 0) ? n : best;
    }, null) ?? "1.0.0"
  );
}

export function bumpSemver(version, bump) {
  const v = parseSemver(version);
  if (!v) throw new Error(`Invalid semantic version: ${version}`);
  return bump === "major"
    ? `${v.major + 1}.0.0`
    : bump === "minor"
      ? `${v.major}.${v.minor + 1}.0`
      : `${v.major}.${v.minor}.${v.patch + 1}`;
}

/** @param {string[]} messages @param {"major"|"minor"|"patch"|null} [fallback] @returns {"major"|"minor"|"patch"|null} */
export function classifyCommitBump(messages, fallback = "patch") {
  let hasMinor = false,
    hasPatch = false;
  for (const raw of messages) {
    const m = raw.trim();
    if (!m) continue;
    if (/^\w+(\([^)]+\))?!:/.test(m) || /^BREAKING[ -]CHANGE:/m.test(m)) return "major";
    if (/^feat(\([^)]+\))?:/.test(m)) hasMinor = true;
    else if (/^(fix|perf)(\([^)]+\))?:/.test(m)) hasPatch = true;
  }
  return hasMinor ? "minor" : hasPatch ? "patch" : fallback;
}
