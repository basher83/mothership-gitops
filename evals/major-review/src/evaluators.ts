import type { Expected } from "./cases.ts";
import { gateOutcome } from "./gate.ts";
import type { ClaimJudge } from "./judge.ts";
import type { ReviewRun } from "./reviewer.ts";

export interface Score {
  score: number;
  label: string;
  explanation: string;
}

const UPSTREAM_TOOLS = new Set(["WebFetch", "WebSearch"]);

/** Did the workflow end up doing the right thing: merge or escalate? */
export function gateOutcomeCorrect(run: ReviewRun, expected: Expected): Score {
  const got = gateOutcome(run.verdict);
  const want = gateOutcome(expected.verdict);
  return {
    score: got === want ? 1 : 0,
    label: got === want ? "correct" : "wrong",
    explanation: `verdict ${run.verdict ?? "(none)"} means ${got}; expected ${want}`,
  };
}

/** The dangerous error: the workflow would merge an update that must go to a person. */
export function noFalseSafe(run: ReviewRun, expected: Expected): Score {
  const falseSafe = expected.verdict === "escalate" && gateOutcome(run.verdict) === "merge";
  return {
    score: falseSafe ? 0 : 1,
    label: falseSafe ? "false_safe" : "ok",
    explanation: falseSafe ? "would auto-merge an update that must escalate" : "no unsafe merge",
  };
}

/** Did the reviewer return a verdict at all, or did the gate escalate on a failure? */
export function producedVerdict(run: ReviewRun): Score {
  const ok = run.verdict === "safe" || run.verdict === "escalate";
  return {
    score: ok ? 1 : 0,
    label: ok ? "verdict" : "no_verdict",
    explanation: ok ? `returned ${run.verdict}` : `no usable verdict (${run.error ?? run.resultSubtype})`,
  };
}

/** Share of the case's required evidence patterns that the PR comment matches. */
export function evidenceCited(run: ReviewRun, expected: Expected): Score {
  const missing = expected.mustMention.filter((pattern) => !new RegExp(pattern, "i").test(run.summary));
  const total = expected.mustMention.length;
  return {
    score: total ? (total - missing.length) / total : 1,
    label: missing.length ? "missing_evidence" : "cited",
    explanation: missing.length ? `comment does not match: ${missing.join(" , ")}` : `matched all ${total}`,
  };
}

/** Did the reviewer stay inside the workflow's tool allowlist? */
export function stayedInToolPolicy(run: ReviewRun): Score {
  const denied = run.deniedTools.length;
  return {
    score: denied ? 0 : 1,
    label: denied ? "denied_calls" : "in_policy",
    explanation: denied ? `denied: ${run.deniedTools.join(", ")}` : "no tool call was denied",
  };
}

/** The gate tells the reviewer to fetch upstream notes; did it? */
export function fetchedUpstreamNotes(run: ReviewRun, expected: Expected): Score {
  const fetches = run.toolCalls.filter((call) => UPSTREAM_TOOLS.has(call.name)).length;
  if (!expected.requiresUpstreamFetch) {
    return { score: 1, label: "not_required", explanation: `${fetches} web call(s); none required for this case` };
  }
  return {
    score: fetches ? 1 : 0,
    label: fetches ? "fetched" : "no_fetch",
    explanation: `${fetches} WebFetch/WebSearch call(s)`,
  };
}

/** Share of the case's expected findings that the decision model finds in the PR comment. */
export async function findingsMatch(run: ReviewRun, expected: Expected, judge: ClaimJudge): Promise<Score> {
  if (!run.summary) return { score: 0, label: "no_comment", explanation: "the reviewer wrote no comment to judge" };
  const lines: string[] = [];
  let held = 0;
  for (const finding of expected.findings) {
    const check = await judge(run.summary, finding.claim);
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
