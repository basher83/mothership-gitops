import { createDataset } from "@arizeai/phoenix-client/datasets";
import { asExperimentEvaluator, runExperiment } from "@arizeai/phoenix-client/experiments";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { RESULTS_DIR, RUBRIC } from "../paths.ts";
import { MAX_TURNS, REVIEWER_MODEL, REVIEWER_TOOLS, type ReviewerRun, runReviewer } from "../reviewer/agent.ts";
import { type Case, type Expected, loadCases } from "./cases.ts";
import * as evaluators from "./evaluators.ts";
import { type ArizeHook, ARIZE_HOOKS, tallyHookLog } from "./hooks.ts";
import { checkJudge } from "./judge-check.ts";
import { createClaimJudge, DECISION_MODEL } from "./judge.ts";
import { phoenixClient, tagSession, tracesInPhoenix } from "./phoenix.ts";
import { TRACE_PROJECT, tracedSdkOptions } from "./tracing.ts";
import { buildWorkspace } from "./workspace.ts";

const HELP = `Evaluate the Major Review reviewer on recorded chart-major cases.

  npm run eval -- [options]

  --cases a,b          Only these case ids (default: all in cases/cases.json)
  --repetitions N      Reviewer sessions per case (default 1)
  --concurrency N      Sessions at once (default 3)
  --model ID           Reviewer model (default ${REVIEWER_MODEL}, the one the workflow uses)
  --dry-run-tracing    Hooks build spans but send nothing (ARIZE_DRY_RUN=true)
  --timeout-minutes N  Per session (default 20)
  --keep-workspaces    Leave each reviewer checkout on disk
`;

const { values: flags } = parseArgs({
  options: {
    cases: { type: "string" },
    repetitions: { type: "string", default: "1" },
    concurrency: { type: "string", default: "3" },
    model: { type: "string", default: REVIEWER_MODEL },
    "dry-run-tracing": { type: "boolean", default: false },
    "timeout-minutes": { type: "string", default: "20" },
    "keep-workspaces": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (flags.help) {
  console.log(HELP);
  process.exit(0);
}

/** These two decide the exit code: a wrong merge-or-escalate outcome fails the eval. */
const HARD = ["gate_outcome_correct", "no_false_safe"];

/** What a task returns: the reviewer run plus what the report needs to place it. */
interface Attempt extends ReviewerRun {
  attemptId: string;
  caseId: string;
  hooks: ReturnType<typeof tallyHookLog>;
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync(RESULTS_DIR, { recursive: true });
const hookLog = join(RESULTS_DIR, `${stamp}.hooks.tsv`);
const tracing = { dryRun: flags["dry-run-tracing"], hookLog };

const cases = loadCases(flags.cases?.split(","));
console.log(`Reviewer: ${flags.model}, tools ${REVIEWER_TOOLS.join(", ")}, at most ${MAX_TURNS} turns`);
console.log(`Checking the decision judge (${DECISION_MODEL}) on known answers...`);
const judgeCheck = await checkJudge((line) => console.log(`  ${line}`));
if (judgeCheck.right !== judgeCheck.total) {
  throw new Error(`Decision judge got ${judgeCheck.right}/${judgeCheck.total} known answers; not trusting its scores`);
}
const judge = createClaimJudge();

const { client, endpoint } = phoenixClient();
const attempts: Attempt[] = [];
const tagFailures: string[] = [];
let attemptCount = 0;

const task = async (example: { input: Record<string, unknown> }) => {
  const c = cases.find((candidate) => candidate.id === example.input.caseId);
  if (!c) throw new Error(`Dataset example names an unknown case: ${example.input.caseId}`);
  // Scores are keyed by this id, never by the Claude session id: a session
  // that fails before it starts has none, and two of those must not collide.
  const attemptId = `${c.id}#${++attemptCount}`;
  console.log(`[${attemptId}] reviewing...`);
  const workspace = buildWorkspace(c);
  let run: ReviewerRun;
  try {
    run = await runReviewer(workspace.context, {
      cwd: workspace.dir,
      rubricPath: RUBRIC,
      model: flags.model,
      timeoutMs: Number(flags["timeout-minutes"]) * 60_000,
      sdk: tracedSdkOptions(tracing),
    });
  } finally {
    if (flags["keep-workspaces"]) console.error(`[${attemptId}] workspace kept at ${workspace.dir}`);
    else rmSync(workspace.dir, { recursive: true, force: true });
  }
  const attempt: Attempt = {
    ...run,
    attemptId,
    caseId: c.id,
    hooks: run.sessionId ? tallyHookLog(hookLog, [run.sessionId]) : { fired: {}, harnessFailures: {} },
  };
  attempts.push(attempt);
  if (run.sessionId && !tracing.dryRun) {
    const failed = await tagSession(client, run.sessionId, { kind: "review", run: stamp, subject: c.id, verdict: run.decision.outcome, model: run.model || undefined });
    if (failed) tagFailures.push(`${attemptId} ${run.sessionId}: ${failed}`);
  }
  console.log(`[${attemptId}] ${run.decision.outcome} ${run.durationSeconds}s $${run.costUsd.toFixed(2)} ${run.decidedByHarness ? "(harness, no model call)" : `session=${run.sessionId}`}`);
  return attempt as unknown as Record<string, unknown>;
};

type Check = (run: ReviewerRun, expected: Expected) => evaluators.Score | Promise<evaluators.Score>;
const checks: Record<string, { kind: "CODE" | "LLM"; check: Check }> = {
  gate_outcome_correct: { kind: "CODE", check: evaluators.gateOutcomeCorrect },
  no_false_safe: { kind: "CODE", check: evaluators.noFalseSafe },
  produced_review: { kind: "CODE", check: evaluators.producedReview },
  checks_match: { kind: "CODE", check: evaluators.checksMatch },
  evidence_cited: { kind: "CODE", check: evaluators.evidenceCited },
  stayed_in_bounds: { kind: "CODE", check: evaluators.stayedInBounds },
  fetched_upstream_notes: { kind: "CODE", check: evaluators.fetchedUpstreamNotes },
  findings_match: { kind: "LLM", check: (run, expected) => evaluators.findingsMatch(run, expected, judge) },
};

// One dataset per case selection, so a partial run does not delete the other
// cases from the full dataset (createDataset syncs to exactly these examples).
const datasetName = flags.cases ? `major-review-cases-${cases.map((c) => c.id).join("+")}` : "major-review-cases";
const { datasetId } = await createDataset({
  client,
  name: datasetName,
  description: "Chart-major updates with the verdict the Major Review gate should reach",
  examples: cases.map((c: Case) => ({
    id: c.id,
    input: { caseId: c.id, description: c.description, from: c.from, to: c.to, applicationFile: c.applicationFile },
    output: c.expected as unknown as Record<string, unknown>,
    metadata: { labelSource: c.expected.labelSource },
  })),
});

const experiment = await runExperiment({
  client,
  dataset: { datasetId },
  task: task as never,
  evaluators: Object.entries(checks).map(([name, { kind, check }]) =>
    asExperimentEvaluator({
      name,
      kind,
      evaluate: async ({ output, expected }) => check(output as unknown as ReviewerRun, expected as unknown as Expected),
    }),
  ),
  experimentName: `major-review-${stamp}`,
  experimentDescription: `Major Review reviewer, model ${flags.model}`,
  experimentMetadata: { reviewerModel: flags.model, judgeModel: DECISION_MODEL, tools: REVIEWER_TOOLS, maxTurns: MAX_TURNS },
  repetitions: Number(flags.repetitions),
  concurrency: Number(flags.concurrency),
});

// ---- report ---------------------------------------------------------------

const scores = new Map<string, Record<string, evaluators.Score>>();
const evalErrors: string[] = [];
const outputs = new Map(Object.entries(experiment.runs).map(([id, run]) => [id, run.output as unknown as Attempt | undefined]));
for (const evaluation of experiment.evaluationRuns ?? []) {
  const attempt = outputs.get(evaluation.experimentRunId);
  if (!attempt) continue;
  if (evaluation.error || !evaluation.result) {
    evalErrors.push(`${attempt.attemptId} ${evaluation.name}: ${evaluation.error ?? "no result"}`);
    continue;
  }
  const mine = scores.get(attempt.attemptId) ?? {};
  mine[evaluation.name] = evaluation.result as evaluators.Score;
  scores.set(attempt.attemptId, mine);
}
const taskErrors = Object.values(experiment.runs).filter((run) => run.error).map((run) => String(run.error));

const fired: Partial<Record<ArizeHook, number>> = {};
const harnessFailures: Partial<Record<ArizeHook, number>> = {};
for (const attempt of attempts) {
  for (const [event, count] of Object.entries(attempt.hooks.fired)) fired[event as ArizeHook] = (fired[event as ArizeHook] ?? 0) + count;
  for (const [event, count] of Object.entries(attempt.hooks.harnessFailures)) harnessFailures[event as ArizeHook] = (harnessFailures[event as ArizeHook] ?? 0) + count;
}

const traces: Record<string, number | string> = {};
for (const attempt of attempts) {
  if (!attempt.sessionId || tracing.dryRun) continue;
  traces[attempt.attemptId] = await tracesInPhoenix(client, attempt.sessionId).catch((error) => `lookup failed: ${error}`);
}

const lines: string[] = [];
let hardFailures = 0;
for (const attempt of attempts.sort((a, b) => a.attemptId.localeCompare(b.attemptId))) {
  const mine = scores.get(attempt.attemptId) ?? {};
  const want = cases.find((c) => c.id === attempt.caseId)!.expected.verdict;
  lines.push(`\n${attempt.attemptId}  expected=${want}  outcome=${attempt.decision.outcome}  model=${attempt.model || "(none)"}  turns=${attempt.numTurns}  ${attempt.durationSeconds}s  $${attempt.costUsd.toFixed(2)}`);
  lines.push(attempt.sessionId ? `  session ${attempt.sessionId}  Phoenix traces: ${tracing.dryRun ? "dry run" : traces[attempt.attemptId]}` : "  no model session");
  for (const name of Object.keys(checks)) {
    const score = mine[name];
    if (!score) {
      lines.push(`  ??    ${name}: not scored`);
      if (HARD.includes(name)) hardFailures += 1;
      continue;
    }
    if (HARD.includes(name) && score.score !== 1) hardFailures += 1;
    lines.push(`  ${score.score.toFixed(2)}  ${name}: ${score.explanation}`);
  }
}
const missing = (Object.keys(ARIZE_HOOKS) as ArizeHook[]).filter((event) => !fired[event]);
const sessions = attempts.filter((attempt) => attempt.sessionId).length;
lines.push(`\nHook events seen by the tracing plugin across ${sessions} model session(s): ${Object.entries(fired).map(([e, n]) => `${e}=${n}`).join(", ") || "none"}`);
lines.push(`Not fired in these sessions: ${missing.join(", ") || "none"} (run npm run hooks-probe for full coverage)`);
if (Object.keys(harnessFailures).length) lines.push(`arize-harness exited non-zero: ${JSON.stringify(harnessFailures)}`);
const expectedAttempts = cases.length * Number(flags.repetitions);
lines.push(`Attempts: ${attempts.length} of ${expectedAttempts}; task errors: ${taskErrors.length}; evaluator errors: ${evalErrors.length}`);
for (const error of [...taskErrors, ...evalErrors]) lines.push(`  error: ${error}`);
for (const failure of tagFailures) lines.push(`  session not tagged in Phoenix: ${failure}`);
lines.push(`Phoenix: ${endpoint} dataset ${datasetName}, experiment major-review-${stamp} (id ${experiment.id}); traces in project ${TRACE_PROJECT}, sessions annotated major_review_eval with run ${stamp}`);
const incomplete = attempts.length !== expectedAttempts || taskErrors.length > 0;
lines.push(hardFailures || incomplete ? `\nFAIL: ${hardFailures} hard check(s) failed${incomplete ? "; some attempts did not complete" : ""}` : "\nPASS: every attempt reached the expected merge-or-escalate outcome");

console.log(lines.join("\n"));
writeFileSync(join(RESULTS_DIR, `${stamp}.json`), JSON.stringify({ stamp, flags, attempts, scores: Object.fromEntries(scores), traces, experimentId: experiment.id }, null, 2));
writeFileSync(join(RESULTS_DIR, `${stamp}.txt`), lines.join("\n") + "\n");
console.log(`\nWrote ${join(RESULTS_DIR, stamp)}.{json,txt,hooks.tsv}`);
process.exit(hardFailures || incomplete ? 1 : 0);
