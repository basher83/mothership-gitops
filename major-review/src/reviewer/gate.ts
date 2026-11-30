/** The four checks of .github/major-review.md, in rubric order. */
export const CHECK_IDS = ["rendered_diff", "manual_steps_and_values", "data_migration", "evidence_complete"] as const;
export type CheckId = (typeof CHECK_IDS)[number];
export type CheckStatus = "clear" | "triggered" | "unknown";

export interface Check {
  id: CheckId;
  status: CheckStatus;
  /** One or two sentences: what was found. */
  finding: string;
  /** Diff hunks, file paths or URLs that back the finding. */
  evidence: string[];
}

/** What the reviewer submits. */
export interface Review {
  verdict: "safe" | "escalate";
  checks: Check[];
  /** Markdown comment for the pull request. */
  summary: string;
}

/** JSON Schema for the reviewer's only output. */
export const REVIEW_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "checks", "summary"],
  properties: {
    verdict: { type: "string", enum: ["safe", "escalate"] },
    checks: {
      type: "array",
      minItems: CHECK_IDS.length,
      maxItems: CHECK_IDS.length,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "status", "finding", "evidence"],
        properties: {
          id: { type: "string", enum: [...CHECK_IDS] },
          status: { type: "string", enum: ["clear", "triggered", "unknown"] },
          finding: { type: "string" },
          evidence: { type: "array", items: { type: "string" } },
        },
      },
    },
    summary: { type: "string" },
  },
};

export interface Decision {
  /** What the workflow does. */
  outcome: "merge" | "escalate";
  /** Why, when the outcome is not simply the reviewer's own verdict. */
  reason: string;
}

/**
 * Turn a review into the workflow's action. The model's verdict is not trusted
 * by itself: a merge needs `safe` and every one of the four checks present
 * exactly once and `clear`. Anything else, including no review, escalates.
 */
export function decide(review: Review | undefined): Decision {
  if (!review) return { outcome: "escalate", reason: "the reviewer returned no review" };
  if (review.verdict !== "safe") return { outcome: "escalate", reason: "the reviewer's verdict is escalate" };
  for (const id of CHECK_IDS) {
    const matching = review.checks.filter((check) => check.id === id);
    if (matching.length !== 1) return { outcome: "escalate", reason: `check ${id} is reported ${matching.length} times` };
    if (matching[0]!.status !== "clear") {
      return { outcome: "escalate", reason: `verdict is safe but check ${id} is ${matching[0]!.status}` };
    }
  }
  return { outcome: "merge", reason: "verdict is safe and all four checks are clear" };
}
