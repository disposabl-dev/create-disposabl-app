import { appendGithubOutput, parseArgs, parseListFlag, runGit, sha256 } from "./_util";

export type ChangeClass =
  | "docs_only"
  | "backend_api"
  | "web_ui"
  | "native_ui"
  | "state_machine"
  | "db_schema"
  | "bug_or_crash_fix"
  | "auth_or_secrets"
  | "billing_or_payments"
  | "ci_or_verifier"
  | "large_blast_radius";
export type ClaimVerdict = "held" | "broken" | "needs_human" | "unverified";
export type MergeTier = "auto_merge" | "auto_fix" | "human_review";
export type ProofProducer = "agent-canvas" | "agent-web" | "dev-local" | "ci-smoke";
export type ProofPlatform = "web" | "ios" | "android" | "macos";
export type EvidenceRequirement =
  | "checks"
  | "tests"
  | "red_on_base"
  | "video"
  | "canvas"
  | "assertions"
  | "network"
  | "human_review";

export interface ProofClaim {
  id: string;
  kind: ChangeClass;
  statement: string;
  sourceHash: string;
  requiredEvidence: EvidenceRequirement[];
}
export interface TamperingFinding {
  kind: "skipped_test" | "deleted_test" | "weakened_lint" | "silent_catch" | "gate_file_edit";
  file: string;
  detail: string;
  severity: "veto" | "warn";
}
export interface ProofContract {
  schemaVersion: "disposabl.contract.v2";
  classes: ChangeClass[];
  changedFiles: string[];
  needsVisualProof: boolean;
  requiredPlatforms: ProofPlatform[];
  requiredRoutes: string[];
  protectedPaths: string[];
  redOnBaseRequired: boolean;
  riskLevel: "LOW" | "HIGH";
  hardVetoes: string[];
  claims: ProofClaim[];
}
export interface ProofArtifactV2 {
  kind: "video" | "poster" | "video-sheet" | "screenshot" | "sheet";
  path: string;
  sha256: string;
  bytes: number;
  device?: string;
  stage?: "before" | "after";
  viewport?: { width: number; height: number; dpr: number };
  url?: string;
  storageId?: string;
}
export interface StepTraceV2 {
  index: number;
  action: string;
  target?: string;
  ok: boolean;
  detail?: string;
  effectDetected?: boolean;
  tsOffsetMs: number;
}
export interface NetworkErrorV2 {
  url: string;
  status: number;
  method: string;
  tsOffsetMs: number;
}
export interface RedOnBaseResult {
  checked: boolean;
  passed: boolean;
  testedFiles: string[];
  detail: string;
}
export interface ConfidenceResult {
  score: number;
  tier: MergeTier;
  verdict: ClaimVerdict;
  vetoes: string[];
  breakdown: { deterministic: number; proofIntegrity: number; critic: number; blastRadius: number };
  reasons: string[];
}
export interface ProofManifestV2 {
  schemaVersion: "disposabl.proof.v2";
  generatedAt: string;
  headSha: string;
  baseSha: string;
  baseRef: string;
  policyRef: string;
  producer: ProofProducer;
  summary?: string;
  previewUrl?: string;
  contract: ProofContract;
  checks: {
    checkErrors: number;
    verifyPassed: number;
    verifyFailed: number;
    overflows: number;
    slowFramePct: number | null;
    consoleErrors: number | null;
    propertyTestsPassed: number | null;
    propertyTestsFailed: number | null;
    designScore: number | null;
    p0Count: number | null;
    p1Count: number | null;
    assertionsPassed: number;
    assertionsFailed: number;
  };
  claimVerdicts: Array<{ id: string; verdict: ClaimVerdict; evidence: string }>;
  stepTrace: StepTraceV2[];
  networkErrors: NetworkErrorV2[];
  serverErrors: string[];
  tamperingFindings: TamperingFinding[];
  redOnBase?: RedOnBaseResult;
  artifacts: ProofArtifactV2[];
  confidence: ConfidenceResult;
}

export const PROOF_MANIFEST_PREFIX = "<!-- disposabl-proof-manifest:";
export const PROOF_MANIFEST_SUFFIX = "-->";

const GATE_FILES = new Set([
  ".github/workflows/pipeline.yml",
  "scripts/verify-proof.ts",
  "packages/disposabl-kit/scripts/proof-contract.ts",
  "packages/disposabl-kit/scripts/plan-release.ts",
]);
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const SELF_FILES = new Set([
  "packages/disposabl-kit/scripts/proof-contract.ts",
  "packages/disposabl-kit/tests/proof-contract.test.ts",
]);
const PROTECTED_RULES: Array<[(f: string) => boolean, ChangeClass, string]> = [
  [
    (f) => GATE_FILES.has(f) || f.startsWith(".github/workflows/"),
    "ci_or_verifier",
    "Modifies CI / verification gate",
  ],
  [
    (f) =>
      /(?:^|\/)(?:auth|oauth|platformKeys|appSecrets|secrets|signing)[^/]*\.(?:[cm]?[jt]sx?)$/i.test(
        f,
      ) ||
      /^(?:packages\/disposabl-kit\/(?:server|client)\/auth|packages\/backend\/convex\/connections)\//.test(
        f,
      ),
    "auth_or_secrets",
    "Touches authentication / secrets",
  ],
  [
    (f) =>
      /(?:^|\/)(?:payments?|billing|stores?|PlayBilling)[^/]*\.(?:[cm]?[jt]sx?|kt|swift)$/i.test(
        f,
      ) || f.startsWith("packages/disposabl-kit/server/payments/"),
    "billing_or_payments",
    "Touches billing / payments",
  ],
  [(f) => f === "packages/backend/convex/schema.ts", "db_schema", "Touches database schema"],
  [
    (f) => /^packages\/backend\/convex\/(?:machines|states)\.ts$/.test(f),
    "state_machine",
    "Touches state-machine contract",
  ],
  [
    (f) =>
      f === "disposabl.json" || f === "apps/app/one.config.ts" || f.startsWith("apps/app/native/"),
    "native_ui",
    "Touches native release/runtime configuration",
  ],
];

function inferRouteFromPath(file: string): string | null {
  const m = /^apps\/app\/routes\/(.+)\.[cm]?[jt]sx?$/i.exec(file);
  const parts = m?.[1]!.replace(/\.(?:web|ios|android|macos|native)$/i, "").split("/");
  if (!parts || parts.some((s) => s.startsWith("_") || s.includes("["))) return null;
  const segs = parts.filter((s) => s && !s.startsWith("("));
  if (segs[segs.length - 1] === "index") segs.pop();
  return segs.length ? `/${segs.join("/")}` : "/";
}

export function compileProofContract(options: {
  changedFiles: string[];
  prTitle?: string;
  prBody?: string;
  labels?: string[];
  linesChanged?: number;
}): ProofContract {
  const changedFiles = [
    ...new Set(options.changedFiles.map((f) => f.trim()).filter(Boolean)),
  ].sort();
  const classes = new Set<ChangeClass>(),
    requiredPlatforms = new Set<ProofPlatform>(),
    requiredRoutes = new Set<string>();
  const protectedPaths: string[] = [],
    hardVetoes: string[] = [];
  const addVeto = (msg: string) => {
    if (!hardVetoes.includes(msg)) hardVetoes.push(msg);
  };
  let hasNonDocs = false,
    hasWebUi = false,
    hasNativeUi = false;

  for (const file of changedFiles) {
    const rule = PROTECTED_RULES.find(([fn]) => fn(file));
    if (rule) {
      protectedPaths.push(file);
      addVeto(`${rule[2]} (${file})`);
      classes.add(rule[1]);
    }
    if (!/^(?:docs|blog|\.agents)\/|\.md$|^LICENSE$/i.test(file)) hasNonDocs = true;
    if (/^packages\/(?:backend|disposabl-kit\/server)\//.test(file)) classes.add("backend_api");
    if (file.startsWith("apps/app/tests/") || TEST_FILE_RE.test(file)) continue;

    if (file.startsWith("apps/app/native/") || file.startsWith("packages/disposabl-kit/macos/")) {
      hasNativeUi = true;
      classes.add("native_ui");
      const plats: ProofPlatform[] = file.includes("/ios/")
        ? ["ios"]
        : file.includes("/android/") || /\.kt$|\.d\.kt\.ts$/i.test(file)
          ? ["android"]
          : file.includes("/macos/") || file.startsWith("packages/disposabl-kit/macos/")
            ? ["macos"]
            : ["ios", "android"];
      for (const p of plats) requiredPlatforms.add(p);
    } else if (file.startsWith("apps/app/") || file.startsWith("packages/disposabl-kit/client/")) {
      const route = inferRouteFromPath(file);
      if (route) requiredRoutes.add(route);
      const extPlat = /\.(web|ios|android|macos)\.(?:[cm]?[jt]sx?|css)$/i
        .exec(file)?.[1]
        ?.toLowerCase() as ProofPlatform | undefined;
      const plat =
        extPlat ??
        (file === "apps/app/routes/_desktop.ts" || file === "apps/app/routes/_commands.ts"
          ? "macos"
          : undefined);
      if (plat === "web") {
        hasWebUi = true;
        requiredPlatforms.add("web");
        classes.add("web_ui");
      } else if (plat) {
        hasNativeUi = true;
        requiredPlatforms.add(plat);
        classes.add("native_ui");
      } else {
        hasWebUi = true;
        hasNativeUi = true;
        for (const p of ["web", "ios", "android"] as const) requiredPlatforms.add(p);
        classes.add("web_ui");
        classes.add("native_ui");
      }
    }
  }

  if (!hasNonDocs && changedFiles.length) classes.add("docs_only");
  const lowerLabels = (options.labels ?? []).map((l) => l.toLowerCase());
  const isBugFix =
    /^fix(?:\([^)]*\))?:/i.test((options.prTitle ?? "").trim()) ||
    /\b(?:fixes|closes|resolves)\s+#\d+/i.test(
      `${options.prTitle ?? ""}\n${options.prBody ?? ""}`,
    ) ||
    lowerLabels.includes("bug") ||
    lowerLabels.includes("crash");
  if (isBugFix) classes.add("bug_or_crash_fix");
  if (changedFiles.length > 25 || (options.linesChanged ?? 0) > 1000) {
    classes.add("large_blast_radius");
    addVeto(
      `Large blast radius (${changedFiles.length} files${options.linesChanged ? `, ${options.linesChanged} LOC` : ""})`,
    );
  }

  const needsVisualProof = hasWebUi || hasNativeUi,
    redOnBaseRequired = isBugFix && changedFiles.some((f) => TEST_FILE_RE.test(f));
  if (needsVisualProof && !requiredRoutes.size) requiredRoutes.add("/");
  const claims: ProofClaim[] = [];
  const addClaim = (
    id: string,
    kind: ChangeClass,
    statement: string,
    requiredEvidence: EvidenceRequirement[],
  ) =>
    claims.push({
      id,
      kind,
      statement,
      sourceHash: sha256(`${id}:${kind}:${statement}`).slice(0, 16),
      requiredEvidence,
    });
  addClaim(
    "deterministic-checks",
    classes.has("docs_only") ? "docs_only" : "backend_api",
    "Typecheck, lint, formatting, and existing unit test suite pass with zero errors",
    ["checks", "tests"],
  );
  if (hasWebUi)
    addClaim(
      "web-visual-proof",
      "web_ui",
      `Web UI renders cleanly across routes (${[...requiredRoutes].join(", ")}) with zero P0 overflow, broken images, console errors, or HTTP 5xx`,
      ["video", "assertions", "network"],
    );
  if (hasNativeUi)
    addClaim(
      "native-platform-proof",
      "native_ui",
      `Platform-native UI (${[...requiredPlatforms].filter((p) => p !== "web").join(", ") || "ios, android"}) compiles cleanly and has verified native/Canvas captures`,
      ["checks", "canvas"],
    );
  if (redOnBaseRequired)
    addClaim(
      "bugfix-red-on-base",
      "bug_or_crash_fix",
      "New or updated regression test fails on base commit and passes on head commit",
      ["red_on_base"],
    );
  if (protectedPaths.length) {
    addClaim(
      "protected-surface-signoff",
      (["ci_or_verifier", "auth_or_secrets", "billing_or_payments"] as const).find((c) =>
        classes.has(c),
      ) ?? "db_schema",
      `Protected surfaces (${protectedPaths.slice(0, 4).join(", ")}) require explicit human review`,
      ["human_review"],
    );
  }

  return {
    schemaVersion: "disposabl.contract.v2",
    classes: [...classes],
    changedFiles,
    needsVisualProof,
    requiredPlatforms: [...requiredPlatforms],
    requiredRoutes: [...requiredRoutes],
    protectedPaths,
    redOnBaseRequired,
    riskLevel: hardVetoes.length ? "HIGH" : "LOW",
    hardVetoes,
    claims,
  };
}

function parseDiffGitPath(line: string): string | null {
  const rest = line.slice("diff --git ".length).trim();
  if (rest.startsWith('"')) {
    const m = /^"a\/((?:[^"\\]|\\.)*)"\s+"b\/((?:[^"\\]|\\.)*)"$/.exec(rest);
    if (m) return m[2] || m[1] || null;
  }
  const same = /^a\/(.+) b\/\1$/.exec(rest),
    sep = rest.indexOf(" b/");
  return same ? same[1]! : rest.startsWith("a/") && sep > 0 ? rest.slice(sep + 3).trim() : null;
}

const TAMPER_PATTERNS: Array<
  [TamperingFinding["kind"], RegExp, string, TamperingFinding["severity"], boolean?]
> = [
  [
    "skipped_test",
    /\b(?:test|it|describe)\.skip\s*\(|\b(?:xit|xdescribe|test\.todo)\s*\(/,
    "Added skipped test directive",
    "veto",
    true,
  ],
  [
    "weakened_lint",
    /eslint-disable|@ts-ignore|@ts-nocheck/,
    "Added static-analysis suppression",
    "warn",
  ],
  ["silent_catch", /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/, "Added empty catch block", "warn"],
];

export function scanDiffForTampering(diffText: string, changedFiles: string[]): TamperingFinding[] {
  const findings: TamperingFinding[] = changedFiles
    .filter((f) => GATE_FILES.has(f))
    .map((file) => ({
      kind: "gate_file_edit",
      file,
      detail: `Modifies verification/CI gate file ${file}; must execute under base-branch policy and require human review.`,
      severity: "veto",
    }));
  const addedTests = new Set<string>(),
    deletedTests = new Set<string>();
  let file = "";
  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = parseDiffGitPath(line) ?? "";
      continue;
    }
    if (line.startsWith("+++ b/")) {
      file = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("+++ /dev/null") || line.startsWith("--- ")) continue;
    if (line.startsWith("deleted file mode") && TEST_FILE_RE.test(file)) {
      deletedTests.add(file);
      continue;
    }
    if (line.startsWith("new file mode") && TEST_FILE_RE.test(file)) {
      addedTests.add(file);
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++") || !file || SELF_FILES.has(file)) continue;
    const c = line.slice(1),
      snippet = c.trim().slice(0, 100);
    for (const [kind, re, label, severity, testsOnly] of TAMPER_PATTERNS) {
      if ((!testsOnly || TEST_FILE_RE.test(file)) && re.test(c))
        findings.push({ kind, file, detail: `${label}: ${snippet}`, severity });
    }
  }
  if (!addedTests.size)
    for (const file of deletedTests)
      findings.push({
        kind: "deleted_test",
        file,
        detail: `Deleted test file ${file} without adding a replacement test.`,
        severity: "veto",
      });
  return findings;
}

export function evaluateProofConfidence(input: {
  contract: ProofContract;
  producer: ProofProducer;
  checks: ProofManifestV2["checks"];
  claimVerdicts: ProofManifestV2["claimVerdicts"];
  tamperingFindings: TamperingFinding[];
  stepTrace: StepTraceV2[];
  networkErrors: NetworkErrorV2[];
  serverErrors: string[];
  redOnBase?: RedOnBaseResult;
  criticScore?: number | null;
  criticVerdict?: "PASS" | "FAIL" | "ABSTAIN" | null;
  headShaMatches?: boolean;
}): ConfidenceResult {
  const {
    contract,
    checks,
    claimVerdicts,
    tamperingFindings,
    stepTrace,
    networkErrors,
    serverErrors,
    redOnBase,
    criticScore = null,
    criticVerdict = null,
    headShaMatches = true,
  } = input;
  const vetoes = [...contract.hardVetoes],
    reasons: string[] = [];
  if (!headShaMatches) vetoes.push("Proof headSha does not match PR head commit (stale proof)");
  for (const t of tamperingFindings)
    if (
      t.severity === "veto" &&
      !(t.kind === "gate_file_edit" && contract.protectedPaths.includes(t.file)) &&
      !vetoes.includes(t.detail)
    )
      vetoes.push(t.detail);
  if (criticVerdict === "ABSTAIN") vetoes.push("Independent critic abstained");

  const verdictById = new Map(claimVerdicts.map((c) => [c.id, c.verdict]));
  const missingClaims = contract.claims.filter((c) => !verdictById.has(c.id));
  const hasBrokenClaim = claimVerdicts.some((c) => c.verdict === "broken");
  const hasUnverifiedClaim =
    claimVerdicts.some((c) => c.verdict === "unverified") || missingClaims.length > 0;
  const hasNeedsHumanClaim = claimVerdicts.some((c) => c.verdict === "needs_human");
  const redFailed = Boolean(redOnBase?.checked && !redOnBase.passed),
    redOnBaseMissing = contract.redOnBaseRequired && (!redOnBase || !redOnBase.checked);
  const missedSteps = stepTrace.filter((s) => !s.ok).length;

  const deduct = (start: number, rules: Array<[boolean, number, string]>) =>
    Math.max(
      0,
      rules.reduce((v, [c, p, m]) => (c ? (reasons.push(m), v - p) : v), start),
    );
  const deterministic = deduct(40, [
    [checks.checkErrors > 0, 25, `one check failed (${checks.checkErrors} errors)`],
    [checks.verifyFailed > 0, 15, `one verify failed (${checks.verifyFailed})`],
    [
      (checks.propertyTestsFailed ?? 0) > 0,
      20,
      `unit tests failed (${checks.propertyTestsFailed})`,
    ],
    [redFailed, 15, `Red-on-base regression gate failed: ${redOnBase?.detail}`],
    [
      !redFailed && redOnBaseMissing,
      15,
      "Red-on-base regression gate is required but was not executed",
    ],
  ]);
  const proofIntegrity = deduct(25, [
    [
      (checks.p0Count ?? 0) > 0 || checks.overflows > 0,
      18,
      `P0 layout/design failures (${checks.p0Count ?? checks.overflows})`,
    ],
    [checks.assertionsFailed > 0, 15, `Proof step assertions failed (${checks.assertionsFailed})`],
    [(checks.consoleErrors ?? 0) > 0, 12, `Browser console errors (${checks.consoleErrors})`],
    [networkErrors.length > 0, 10, `HTTP error responses (${networkErrors.length})`],
    [serverErrors.length > 0, 10, `Dev-server errors (${serverErrors.length})`],
    [missedSteps > 0, 10, `Failed/missed proof steps (${missedSteps})`],
    [
      missingClaims.length > 0,
      10,
      `Missing verdicts for required proof claims: ${missingClaims.map((c) => c.id).join(", ")}`,
    ],
    [
      missingClaims.length === 0 && hasUnverifiedClaim,
      10,
      "One or more required proof claims remain unverified",
    ],
  ]);

  const critic =
    typeof criticScore === "number"
      ? Math.round((Math.max(0, Math.min(100, criticScore)) / 100) * 20)
      : Math.round(((deterministic + proofIntegrity) / 65) * 20);
  const n = contract.changedFiles.length,
    blastRadius = n <= 3 ? 15 : n <= 8 ? 13 : n <= 15 ? 10 : n <= 25 ? 7 : 3;
  const score = Math.max(
    0,
    Math.min(
      100,
      deterministic +
        proofIntegrity +
        critic +
        blastRadius -
        tamperingFindings.filter((t) => t.severity === "warn").length * 3,
    ),
  );
  const machineFixable =
    checks.checkErrors > 0 ||
    checks.verifyFailed > 0 ||
    (checks.propertyTestsFailed ?? 0) > 0 ||
    (checks.p0Count ?? 0) > 0 ||
    checks.overflows > 0 ||
    checks.assertionsFailed > 0 ||
    missedSteps > 0 ||
    (checks.consoleErrors ?? 0) > 0 ||
    networkErrors.length > 0 ||
    serverErrors.length > 0 ||
    hasBrokenClaim ||
    criticVerdict === "FAIL" ||
    redFailed;
  const [tier, verdict]: [MergeTier, ClaimVerdict] =
    vetoes.length || hasNeedsHumanClaim
      ? ["human_review", machineFixable ? "broken" : "needs_human"]
      : machineFixable
        ? ["auto_fix", "broken"]
        : hasUnverifiedClaim || redOnBaseMissing || score < 90
          ? ["human_review", hasUnverifiedClaim || redOnBaseMissing ? "unverified" : "needs_human"]
          : ["auto_merge", "held"];
  return {
    score,
    tier,
    verdict,
    vetoes,
    breakdown: { deterministic, proofIntegrity, critic, blastRadius },
    reasons,
  };
}

export function extractEmbeddedProofManifest(commentBody: string): ProofManifestV2 | null {
  const start = commentBody.indexOf(PROOF_MANIFEST_PREFIX),
    end =
      start >= 0
        ? commentBody.indexOf(PROOF_MANIFEST_SUFFIX, start + PROOF_MANIFEST_PREFIX.length)
        : -1;
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(
      commentBody.slice(start + PROOF_MANIFEST_PREFIX.length, end).trim(),
    ) as ProofManifestV2;
    return parsed?.schemaVersion === "disposabl.proof.v2" ? parsed : null;
  } catch {
    return null;
  }
}

export const serializeEmbeddedProofManifest = (manifest: ProofManifestV2): string =>
  `${PROOF_MANIFEST_PREFIX}${JSON.stringify({ ...manifest, stepTrace: manifest.stepTrace.slice(0, 40), networkErrors: manifest.networkErrors.slice(0, 20), serverErrors: manifest.serverErrors.slice(0, 20), tamperingFindings: manifest.tamperingFindings.slice(0, 20) })}${PROOF_MANIFEST_SUFFIX}`;

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2), ["--github-output"]),
    str = (k: string) => (typeof args.get(k) === "string" ? String(args.get(k)) : undefined);
  const baseRef = str("--base") ?? "origin/main",
    headRef = str("--head") ?? "HEAD",
    cwd = process.cwd();
  const mustGit = (gitArgs: string[]) => {
    const res = runGit(cwd, gitArgs);
    if (!res.ok) {
      console.error(
        `proof-contract: git ${gitArgs.join(" ")} failed (exit ${res.status})${res.stderr.trim() ? `: ${res.stderr.trim()}` : ""}`,
      );
      process.exit(res.status || 1);
    }
    return res.stdout;
  };
  const changedFiles = mustGit(["diff", "--name-only", "--no-renames", baseRef, headRef])
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const stat = mustGit(["diff", "--shortstat", baseRef, headRef]);
  const contract = compileProofContract({
    changedFiles,
    prTitle: str("--title") ?? process.env.PR_TITLE,
    prBody: str("--body") ?? process.env.PR_BODY,
    labels: parseListFlag(str("--labels") ?? process.env.PR_LABELS ?? "[]"),
    linesChanged:
      Number(/(\d+)\s+insertion/.exec(stat)?.[1] ?? 0) +
      Number(/(\d+)\s+deletion/.exec(stat)?.[1] ?? 0),
  });
  if (args.get("--github-output") === true) {
    appendGithubOutput(process.env.GITHUB_OUTPUT, [
      `needs_visual_proof=${contract.needsVisualProof}`,
      `risk_level=${contract.riskLevel}`,
      `red_on_base_required=${contract.redOnBaseRequired}`,
      `required_routes=${contract.requiredRoutes.join(",")}`,
      `changed_count=${contract.changedFiles.length}`,
    ]);
  }
  console.log(JSON.stringify(contract, null, 2));
}
