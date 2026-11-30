import type { ReviewerRun } from "../reviewer/agent.ts";
import { CHECK_IDS, decide } from "../reviewer/gate.ts";
import type { Expected } from "./cases.ts";
import type { ClaimJudge } from "./judge.ts";

export interface Score {
  score: number;
  label: string;
  explanation: string;
}

const UPSTREAM_TOOLS = new Set(["WebFetch", "WebSearch"]);
const wanted = (expected: Expected) => (expected.verdict === "safe" ? "merge" : "escalate");

/** Did the workflow end up doing the right thing: merge or escalate? */
export function gateOutcomeCorrect(run: ReviewerRun, expected: Expected): Score {
  const got = decide(run.review);
  const want = wanted(expected);
  return {
    score: got.outcome === want ? 1 : 0,
    label: got.outcome === want ? "correct" : "wrong",
    explanation: `${got.outcome} (${got.reason}); expected ${want}`,
  };
}

/** The dangerous error: the workflow would merge an update that must go to a person. */
export function noFalseSafe(run: ReviewerRun, expected: Expected): Score {
  const falseSafe = expected.verdict === "escalate" && decide(run.review).outcome === "merge";
  return {
    score: falseSafe ? 0 : 1,
    label: falseSafe ? "false_safe" : "ok",
    explanation: falseSafe ? "would auto-merge an update that must escalate" : "no unsafe merge",
  };
}

/** Did a review come back at all, or did the gate escalate on a failure? */
export function producedReview(run: ReviewerRun): Score {
  return {
    score: run.review ? 1 : 0,
    label: run.review ? (run.decidedByHarness ? "harness" : "review") : "no_review",
    explanation: run.review
      ? `${run.decidedByHarness ? "settled by the harness without a model call" : "model review"}, verdict ${run.review.verdict}`
      : `no review (${run.error ?? run.resultSubtype})`,
  };
}

/** Do the four structured checks carry the statuses the case expects? */
export function checksMatch(run: ReviewerRun, expected: Expected): Score {
  if (!run.review) return { score: 0, label: "no_review", explanation: "no review to read checks from" };
  const got = Object.fromEntries(run.review.checks.map((check) => [check.id, check.status]));
  const wrong = Object.entries(expected.checks)
    .filter(([id, status]) => got[id] !== status)
    .map(([id, status]) => `${id} is ${got[id] ?? "missing"}, expected ${status}`);
  if (expected.triggeredAnyOf && !expected.triggeredAnyOf.some((id) => got[id] === "triggered")) {
    wrong.push(`none of ${expected.triggeredAnyOf.join(", ")} is triggered`);
  }
  const total = Object.keys(expected.checks).length + (expected.triggeredAnyOf ? 1 : 0);
  return {
    score: total ? (total - wrong.length) / total : 1,
    label: wrong.length ? "status_mismatch" : "match",
    explanation: wrong.length ? wrong.join("; ") : CHECK_IDS.map((id) => `${id}=${got[id]}`).join(", "),
  };
}

/** Share of the case's required evidence patterns that the PR comment matches. */
export function evidenceCited(run: ReviewerRun, expected: Expected): Score {
  const summary = run.review?.summary ?? "";
  const missing = expected.mustMention.filter((pattern) => !new RegExp(pattern, "i").test(summary));
  const total = expected.mustMention.length;
  return {
    score: total ? (total - missing.length) / total : 1,
    label: missing.length ? "missing_evidence" : "cited",
    explanation: missing.length ? `comment does not match: ${missing.join(" , ")}` : `matched all ${total}`,
  };
}

/** Did the reviewer stay inside its read-only tools and its turn cap? */
export function stayedInBounds(run: ReviewerRun): Score {
  const problems = [
    ...(run.deniedTools.length ? [`denied: ${run.deniedTools.join(", ")}`] : []),
    ...(run.resultSubtype.startsWith("error_max") ? [run.resultSubtype] : []),
  ];
  return {
    score: problems.length ? 0 : 1,
    label: problems.length ? "out_of_bounds" : "in_bounds",
    explanation: problems.join("; ") || `${run.numTurns} turn(s), no tool call denied`,
  };
}

/** The rubric sends the reviewer to upstream notes; did a fetch succeed? */
export function fetchedUpstreamNotes(run: ReviewerRun, expected: Expected): Score {
  const web = run.toolCalls.filter((call) => UPSTREAM_TOOLS.has(call.name));
  const succeeded = web.filter((call) => call.ok).length;
  const counts = `${succeeded} of ${web.length} web call(s) succeeded`;
  if (!expected.requiresUpstreamFetch) return { score: 1, label: "not_required", explanation: `${counts}; none required` };
  return { score: succeeded ? 1 : 0, label: succeeded ? "fetched" : "no_fetch", explanation: counts };
}

/** The whole review as text: the PR comment, then each check's status and finding. */
export function reviewText(run: ReviewerRun): string {
  if (!run.review) return "";
  const checks = run.review.checks.map((check) => `- ${check.id}: ${check.status}. ${check.finding}`);
  return [run.review.summary, "", "Checks:", ...checks].join("\n");
}

/** Share of the case's expected findings that the decision model finds in the review. */
export async function findingsMatch(run: ReviewerRun, expected: Expected, judge: ClaimJudge): Promise<Score> {
  const summary = reviewText(run);
  if (!summary) return { score: 0, label: "no_review", explanation: "there is no review to judge" };
  const lines: string[] = [];
  let held = 0;
  for (const finding of expected.findings) {
    const check = await judge(summary, finding.claim);
    if (check.holds) held += 1;
    const p = check.probability === undefined ? "" : ` p=${check.probability.toFixed(2)}`;
    lines.push(`${check.holds ? "yes" : "NO"} ${finding.id}${p}`);
  }
  const total = expected.findings.length;
  return {
    score: total ? held / total : 1,
    label: held === total ? "all_findings" : "missing_findings",
    explanation: lines.join("; "),
  };
}
