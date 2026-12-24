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
const CATEGORY_THRESHOLD = 0.65;
const MAX_CATEGORY_LABELS = 3;
const KIND_OVERRIDE_THRESHOLD = 0.7;
const NEEDS_REPRO_THRESHOLD = 0.7;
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
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cost?: number;
  };
};

function clamp01(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(1, value));
}

/**
 * Single-pass zero-output-token triage via Convex AI Gateway Decisions API (`google/gemini-decision-2`).
 * Returns `null` when AI Gateway is unavailable (e.g. Convex free tier) or returns an error.
 */
export async function triageFeedbackWithDecisionModel(
  input: FeedbackDecisionInput,
  opts?: FeedbackDecisionOptions,
): Promise<FeedbackDecisionTriage | null> {
  try {
    const [baseUrl, token] = await Promise.all([
      opts?.baseUrl !== undefined
        ? Promise.resolve(opts.baseUrl)
        : getServiceUrl("ai-gateway").catch(() => undefined),
      opts?.token !== undefined
        ? Promise.resolve(opts.token)
        : getServiceToken("ai-gateway").catch(() => undefined),
    ]);
    if (!baseUrl || !token) return null;

    const model = opts?.model ?? DEFAULT_FEEDBACK_MODEL;
    const fetchImpl = opts?.fetchImpl ?? fetch;
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/alpha/decisions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        state: {
          reportedKind: input.kind,
          source: input.source,
          platform: input.platform,
          ...(input.title ? { title: input.title } : {}),
          message: input.message.slice(0, 6_000),
          ...(input.context ? { context: input.context.slice(0, 2_000) } : {}),
          hasAttachments: Boolean(input.hasAttachments),
        },
        questions: {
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
          enhancement: {
            type: "noul",
            instructions: "True if this requests a new capability, feature, or product improvement.",
          },
          ux: {
            type: "noul",
            instructions: "True if this involves usability, layout, navigation, accessibility, or visual polish.",
          },
          crash: {
            type: "noul",
            instructions: "True if this reports an uncaught exception, freeze, white screen, or app crash.",
          },
          performance: {
            type: "noul",
            instructions: "True if this reports slowness, lag, high memory/CPU usage, or poor responsiveness.",
          },
          docs: {
            type: "noul",
            instructions:
              "True if this concerns documentation, onboarding copy, API reference, or unclear instructions.",
          },
          security: {
            type: "noul",
            instructions:
              "True if this involves a security vulnerability, auth/permission bypass, or secret exposure.",
          },
          needsRepro: {
            type: "noul",
            instructions:
              "True if this is a bug report lacking clear reproduction steps, error details, or context.",
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;

    const data = (await res.json().catch(() => null)) as {
      model?: unknown;
      answers?: Record<
        string,
        { type?: unknown; choice?: unknown; probabilities?: Record<string, unknown>; noul?: unknown }
      >;
      usage?: { input_tokens?: number; output_tokens?: number; cost?: number };
    } | null;
    if (!data || typeof data !== "object" || !data.answers || typeof data.answers !== "object") return null;

    const answers = data.answers;
    const rawPriority = answers.priority?.choice;
    if (typeof rawPriority !== "string" || !PRIORITIES.has(rawPriority as FeedbackPriority)) return null;
    const priority = rawPriority as FeedbackPriority;
    const priorityConfidence = clamp01(answers.priority?.probabilities?.[priority]) ?? 0;

    let kind: FeedbackKind = input.kind;
    let kindConfidence = 0;
    const rawKind = answers.kind?.choice;
    if (rawKind === "bug" || rawKind === "feedback") {
      const choiceProb = clamp01(answers.kind?.probabilities?.[rawKind]);
      if (rawKind === input.kind || choiceProb === undefined || choiceProb >= KIND_OVERRIDE_THRESHOLD) {
        kind = rawKind;
        kindConfidence = choiceProb ?? 1;
      } else {
        kind = input.kind;
        kindConfidence = clamp01(answers.kind?.probabilities?.[input.kind]) ?? 1 - choiceProb;
      }
    }

    const scoredCategories = CATEGORY_LABELS.map((category) => ({
      category,
      score: clamp01(answers[category]?.noul),
    }))
      .filter(
        (entry): entry is { category: FeedbackCategory; score: number } =>
          entry.score !== undefined && entry.score >= CATEGORY_THRESHOLD,
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_CATEGORY_LABELS);

    const labels = scoredCategories.map((entry) => entry.category);
    const labelScores: Partial<Record<FeedbackCategory, number>> = {};
    for (const entry of scoredCategories) labelScores[entry.category] = entry.score;

    const needsReproConfidence = clamp01(answers.needsRepro?.noul) ?? 0;
    const needsRepro =
      needsReproConfidence >= NEEDS_REPRO_THRESHOLD && kind === "bug" && input.source !== "runtime";

    return {
      model: typeof data.model === "string" && data.model.trim() ? data.model : model,
      kind,
      priority,
      labels,
      needsRepro,
      confidence: {
        kind: kindConfidence,
        priority: priorityConfidence,
        needsRepro: needsReproConfidence,
        labels: labelScores,
      },
      ...(data.usage && typeof data.usage === "object" ? { usage: data.usage } : {}),
    };
  } catch {
    return null;
  }
}
