import { getServiceToken, getServiceUrl } from "convex/server";

export const DEFAULT_FEEDBACK_MODEL = "google/gemini-decision-2";
export type FeedbackKind = "bug" | "feedback";
export type FeedbackSource = "human" | "agent" | "runtime";
export type FeedbackPriority = "critical" | "high" | "medium" | "low";
export type FeedbackCategory = "enhancement" | "ux" | "crash" | "performance" | "docs" | "security";

const CATEGORY_LABELS: readonly FeedbackCategory[] = [
  "crash",
  "security",
  "performance",
  "ux",
  "enhancement",
  "docs",
];
const PRIORITIES = new Set<FeedbackPriority>(["critical", "high", "medium", "low"]);
const noul = (instructions: string) => ({ type: "noul" as const, instructions });
const QUESTIONS = {
  kind: {
    type: "choice",
    instructions: "Classify whether this report describes a bug or general product feedback.",
    criteria: {
      bug: "Software defect, crash, broken behavior, error, or regression.",
      feedback: "Feature request, UX suggestion, praise, question, or general product feedback.",
    },
  },
  priority: {
    type: "choice",
    instructions: "Assess engineering triage priority for this report.",
    criteria: {
      critical: "App crash, data loss, security vulnerability, auth/billing broken, or blocker.",
      high: "Major broken workflow or severe UX/performance issue with no easy workaround.",
      medium: "Noticeable bug, UX friction, or high-value enhancement.",
      low: "Minor polish, cosmetic tweak, docs improvement, or nice-to-have idea.",
    },
  },
  enhancement: noul("True if this requests a new capability, feature, or product improvement."),
  ux: noul("True if this involves usability, layout, navigation, accessibility, or visual polish."),
  crash: noul("True if this reports an uncaught exception, freeze, white screen, or app crash."),
  performance: noul(
    "True if this reports slowness, lag, high memory/CPU usage, or poor responsiveness.",
  ),
  docs: noul(
    "True if this concerns documentation, onboarding copy, API reference, or unclear instructions.",
  ),
  security: noul(
    "True if this involves a security vulnerability, auth/permission bypass, or secret exposure.",
  ),
  needsRepro: noul(
    "True if this is a bug report lacking clear reproduction steps, error details, or context.",
  ),
} as const;

export type FeedbackDecisionInput = {
  kind: FeedbackKind;
  source: FeedbackSource;
  platform: string;
  title?: string;
  message: string;
  context?: string;
  hasAttachments?: boolean;
};
export type FeedbackDecisionOptions = {
  model?: string;
  baseUrl?: string | null;
  token?: string | null;
  fetchImpl?: typeof fetch;
};
export type FeedbackDecisionTriage = {
  model: string;
  kind: FeedbackKind;
  priority: FeedbackPriority;
  labels: FeedbackCategory[];
  needsRepro: boolean;
  confidence: {
    kind: number;
    priority: number;
    needsRepro: number;
    labels: Partial<Record<FeedbackCategory, number>>;
  };
  usage?: { input_tokens?: number; output_tokens?: number; cost?: number };
};

const clamp01 = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : undefined;

export async function triageFeedbackWithDecisionModel(
  input: FeedbackDecisionInput,
  opts?: FeedbackDecisionOptions,
): Promise<FeedbackDecisionTriage | null> {
  try {
    const [baseUrl, token] = await Promise.all([
      opts?.baseUrl !== undefined
        ? opts.baseUrl
        : getServiceUrl("ai-gateway").catch(() => undefined),
      opts?.token !== undefined ? opts.token : getServiceToken("ai-gateway").catch(() => undefined),
    ]);
    if (!baseUrl || !token) return null;
    const model = opts?.model ?? DEFAULT_FEEDBACK_MODEL;
    const res = await (opts?.fetchImpl ?? fetch)(`${baseUrl.replace(/\/+$/, "")}/alpha/decisions`, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        questions: QUESTIONS,
        state: {
          reportedKind: input.kind,
          source: input.source,
          platform: input.platform,
          ...(input.title ? { title: input.title } : {}),
          message: input.message.slice(0, 6_000),
          ...(input.context ? { context: input.context.slice(0, 2_000) } : {}),
          hasAttachments: Boolean(input.hasAttachments),
        },
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      model?: unknown;
      answers?: Record<
        string,
        { choice?: unknown; probabilities?: Record<string, unknown>; noul?: unknown }
      >;
      usage?: { input_tokens?: number; output_tokens?: number; cost?: number };
    } | null;
    const answers = data?.answers,
      rawPriority = answers && typeof answers === "object" ? answers.priority?.choice : undefined;
    if (
      !answers ||
      typeof rawPriority !== "string" ||
      !PRIORITIES.has(rawPriority as FeedbackPriority)
    )
      return null;
    const priority = rawPriority as FeedbackPriority;

    let kind: FeedbackKind = input.kind,
      kindConfidence = 0;
    const rawKind = answers.kind?.choice;
    if (rawKind === "bug" || rawKind === "feedback") {
      const prob = clamp01(answers.kind?.probabilities?.[rawKind]);
      if (rawKind === input.kind || prob === undefined || prob >= 0.7) {
        kind = rawKind;
        kindConfidence = prob ?? 1;
      } else kindConfidence = clamp01(answers.kind?.probabilities?.[input.kind]) ?? 1 - prob;
    }

    const scored = CATEGORY_LABELS.map((category) => ({
      category,
      score: clamp01(answers[category]?.noul),
    }))
      .filter(
        (e): e is { category: FeedbackCategory; score: number } =>
          e.score !== undefined && e.score >= 0.65,
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    const needsReproConfidence = clamp01(answers.needsRepro?.noul) ?? 0;
    return {
      model: typeof data.model === "string" && data.model.trim() ? data.model : model,
      kind,
      priority,
      labels: scored.map((e) => e.category),
      needsRepro: needsReproConfidence >= 0.7 && kind === "bug" && input.source !== "runtime",
      confidence: {
        kind: kindConfidence,
        priority: clamp01(answers.priority?.probabilities?.[priority]) ?? 0,
        needsRepro: needsReproConfidence,
        labels: Object.fromEntries(scored.map((e) => [e.category, e.score])),
      },
      ...(data.usage && typeof data.usage === "object" ? { usage: data.usage } : {}),
    };
  } catch {
    return null;
  }
}
