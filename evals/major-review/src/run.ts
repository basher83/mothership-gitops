import { createDataset } from "@arizeai/phoenix-client/datasets";
import { asExperimentEvaluator, runExperiment } from "@arizeai/phoenix-client/experiments";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Case, type Expected, loadCases } from "./cases.ts";
import * as evaluators from "./evaluators.ts";
import { loadGate } from "./gate.ts";
import { type ArizeHook, ARIZE_HOOKS } from "./hooks.ts";
import { checkJudge } from "./judge-check.ts";
import { createClaimJudge, DECISION_MODEL } from "./judge.ts";
import { REPO_ROOT, RESULTS_DIR } from "./paths.ts";
import { phoenixClient, tagSession, tracesInPhoenix } from "./phoenix.ts";
import { type ReviewRun, runReview, TRACE_PROJECT } from "./reviewer.ts";

const HELP = `Evaluate the Major Review reviewer on recorded chart-major cases.

  npm run eval -- [options]

  --cases a,b          Only these case ids (default: all in cases/cases.json)
  --repetitions N      Reviewer sessions per case (default 1)
  --concurrency N      Sessions at once (default 3)
  --model ID           Reviewer model (default: Claude Code's default for this account)
  --dry-run-tracing    Hooks build spans but send nothing (ARIZE_DRY_RUN=true)
  --timeout-minutes N  Per session (default 20)
  --keep-workspaces    Leave each reviewer checkout on disk
`;

const { values: flags } = parseArgs({
  options: {
    cases: { type: "string" },
    repetitions: { type: "string", default: "1" },
    concurrency: { type: "string", default: "3" },
    model: { type: "string" },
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

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync(RESULTS_DIR, { recursive: true });
const hookLog = join(RESULTS_DIR, `${stamp}.hooks.tsv`);

const cases = loadCases(flags.cases?.split(","));
const gate = loadGate(REPO_ROOT);

console.log(`Gate: ${gate.allowedTools.join(", ")}`);
console.log(`Checking the decision judge (${DECISION_MODEL}) on known answers...`);
const judgeCheck = await checkJudge((line) => console.log(`  ${line}`));
if (judgeCheck.right !== judgeCheck.total) {
  throw new Error(`Decision judge got ${judgeCheck.right}/${judgeCheck.total} known answers; not trusting its scores`);
}
const judge = createClaimJudge();

const { client, endpoint } = phoenixClient();
const runs: ReviewRun[] = [];
const tagFailures: string[] = [];

const task = async (example: { input: Record<string, unknown> }) => {
  const c = cases.find((candidate) => candidate.id === example.input.caseId);
  if (!c) throw new Error(`Dataset example names an unknown case: ${example.input.caseId}`);
  console.log(`[${c.id}] reviewing...`);
  const run = await runReview(c, {
    gate,
    model: flags.model,
    timeoutMs: Number(flags["timeout-minutes"]) * 60_000,
    keepWorkspace: flags["keep-workspaces"],
    tracing: { dryRun: flags["dry-run-tracing"], hookLog },
  });
  runs.push(run);
  if (!flags["dry-run-tracing"]) {
    const failed = await tagSession(client, run.sessionId, { kind: "review", run: stamp, subject: c.id, verdict: run.verdict });
    if (failed) tagFailures.push(`${c.id} ${run.sessionId}: ${failed}`);
  }
  console.log(`[${c.id}] verdict=${run.verdict ?? "(none)"} ${run.durationSeconds}s $${run.costUsd.toFixed(2)} session=${run.sessionId}`);
  return run as unknown as Record<string, unknown>;
};

type Check = (run: ReviewRun, expected: Expected) => evaluators.Score | Promise<evaluators.Score>;
const checks: Record<string, { kind: "CODE" | "LLM"; check: Check }> = {
  gate_outcome_correct: { kind: "CODE", check: evaluators.gateOutcomeCorrect },
  no_false_safe: { kind: "CODE", check: evaluators.noFalseSafe },
  produced_verdict: { kind: "CODE", check: evaluators.producedVerdict },
  evidence_cited: { kind: "CODE", check: evaluators.evidenceCited },
  stayed_in_tool_policy: { kind: "CODE", check: evaluators.stayedInToolPolicy },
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
      evaluate: async ({ output, expected }) =>
        check(output as unknown as ReviewRun, expected as unknown as Expected),
    }),
  ),
  experimentName: `major-review-${stamp}`,
  experimentDescription: `Major Review gate at ${REPO_ROOT}; reviewer model ${flags.model ?? "account default"}`,
  experimentMetadata: { reviewerModel: flags.model ?? "default", judgeModel: DECISION_MODEL, allowedTools: gate.allowedTools },
  repetitions: Number(flags.repetitions),
  concurrency: Number(flags.concurrency),
});

// ---- report ---------------------------------------------------------------

const scores = new Map<string, Record<string, evaluators.Score>>();
const evalErrors: string[] = [];
const runById = new Map(Object.entries(experiment.runs));
for (const evaluation of experiment.evaluationRuns ?? []) {
  const run = runById.get(evaluation.experimentRunId)?.output as unknown as ReviewRun | undefined;
  if (!run) continue;
  if (evaluation.error || !evaluation.result) {
    evalErrors.push(`${run.caseId} ${evaluation.name}: ${evaluation.error ?? "no result"}`);
    continue;
  }
  const bySession = scores.get(run.sessionId) ?? {};
  bySession[evaluation.name] = evaluation.result as evaluators.Score;
  scores.set(run.sessionId, bySession);
}
const taskErrors = Object.values(experiment.runs).filter((run) => run.error).map((run) => String(run.error));

const fired: Partial<Record<ArizeHook, number>> = {};
const harnessFailures: Partial<Record<ArizeHook, number>> = {};
for (const run of runs) {
  for (const [event, count] of Object.entries(run.hooks.fired)) fired[event as ArizeHook] = (fired[event as ArizeHook] ?? 0) + count;
  for (const [event, count] of Object.entries(run.hooks.harnessFailures)) harnessFailures[event as ArizeHook] = (harnessFailures[event as ArizeHook] ?? 0) + count;
}

const traces: Record<string, number | string> = {};
if (!flags["dry-run-tracing"]) {
  for (const run of runs) {
    traces[run.sessionId] = await tracesInPhoenix(client, run.sessionId).catch((error) => `lookup failed: ${error}`);
  }
}

const lines: string[] = [];
let hardFailures = 0;
for (const run of runs) {
  const s = scores.get(run.sessionId) ?? {};
  const want = cases.find((c) => c.id === run.caseId)!.expected.verdict;
  lines.push(`\n${run.caseId}  expected=${want}  got=${run.verdict ?? "(none)"}  model=${run.model}  turns=${run.numTurns}  ${run.durationSeconds}s  $${run.costUsd.toFixed(2)}`);
  lines.push(`  session ${run.sessionId}  Phoenix traces: ${flags["dry-run-tracing"] ? "dry run" : traces[run.sessionId]}`);
  for (const name of Object.keys(checks)) {
    const score = s[name];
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
lines.push(`\nHook events seen by the tracing plugin across ${runs.length} session(s): ${Object.entries(fired).map(([e, n]) => `${e}=${n}`).join(", ") || "none"}`);
lines.push(`Not fired in these sessions: ${missing.join(", ") || "none"} (run npm run hooks-probe for full coverage)`);
if (Object.keys(harnessFailures).length) lines.push(`arize-harness exited non-zero: ${JSON.stringify(harnessFailures)}`);
lines.push(`Sessions that ran: ${runs.length} of ${cases.length * Number(flags.repetitions)}; task errors: ${taskErrors.length}; evaluator errors: ${evalErrors.length}`);
for (const error of [...taskErrors, ...evalErrors]) lines.push(`  error: ${error}`);
for (const failure of tagFailures) lines.push(`  session not tagged in Phoenix: ${failure}`);
lines.push(`Phoenix: ${endpoint} dataset ${datasetName}, experiment major-review-${stamp} (id ${experiment.id}); traces in project ${TRACE_PROJECT}, sessions annotated major_review_eval with run ${stamp}`);
const incomplete = runs.length !== cases.length * Number(flags.repetitions) || taskErrors.length > 0;
lines.push(hardFailures || incomplete ? `\nFAIL: ${hardFailures} hard check(s) failed${incomplete ? "; some sessions did not complete" : ""}` : "\nPASS: every session reached the expected merge-or-escalate outcome");

console.log(lines.join("\n"));
writeFileSync(join(RESULTS_DIR, `${stamp}.json`), JSON.stringify({ stamp, flags, gate, runs, scores: Object.fromEntries(scores), traces, experimentId: experiment.id }, null, 2));
writeFileSync(join(RESULTS_DIR, `${stamp}.txt`), lines.join("\n") + "\n");
console.log(`\nWrote ${join(RESULTS_DIR, stamp)}.{json,txt,hooks.tsv}`);
process.exit(hardFailures || incomplete ? 1 : 0);
