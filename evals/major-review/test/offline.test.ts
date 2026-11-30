// Offline checks: no model, gateway or Phoenix calls. Safe for CI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Expected, fixturePath, loadCases } from "../src/cases.ts";
import * as evaluators from "../src/evaluators.ts";
import { gateOutcome, loadGate, renderPrompt } from "../src/gate.ts";
import { ARIZE_HOOKS, missingHooks, tallyHookLog } from "../src/hooks.ts";
import { EVAL_DIR, GH_SHIM_DIR, REPO_ROOT, TRACING_PLUGIN } from "../src/paths.ts";
import type { ReviewRun } from "../src/reviewer.ts";
import { revisionDiff } from "../src/workspace.ts";

const run = (overrides: Partial<ReviewRun>): ReviewRun => ({
  caseId: "x", summary: "", sessionId: "s", model: "m", resultSubtype: "success", toolCalls: [],
  deniedTools: [], numTurns: 1, costUsd: 0, durationSeconds: 1, hooks: { fired: {}, harnessFailures: {} },
  ...overrides,
});
const expected = (overrides: Partial<Expected>): Expected => ({
  verdict: "escalate", labelSource: "test", requiresUpstreamFetch: true, mustMention: [], findings: [], ...overrides,
});

test("the workflow still carries a prompt, an allowlist and a verdict schema", () => {
  const gate = loadGate(REPO_ROOT);
  assert.match(gate.promptTemplate, /major-review\.md/);
  assert.ok(gate.allowedTools.includes("Bash(gh pr view:*)"));
  assert.deepEqual((gate.outputSchema as any).properties.verdict.enum, ["safe", "escalate"]);
  assert.match(renderPrompt(gate.promptTemplate, 7, "o/r"), /#7\s+in o\/r/);
  assert.ok(existsSync(join(REPO_ROOT, ".github/major-review.md")));
});

test("only an explicit safe merges", () => {
  assert.equal(gateOutcome("safe"), "merge");
  for (const verdict of ["escalate", "SAFE", "", undefined]) assert.equal(gateOutcome(verdict), "escalate");
});

test("a merge of an update that must escalate is the one hard failure", () => {
  const wrong = run({ verdict: "safe" });
  assert.equal(evaluators.noFalseSafe(wrong, expected({})).score, 0);
  assert.equal(evaluators.gateOutcomeCorrect(wrong, expected({})).score, 0);
  // A crashed review escalates in the workflow, so it is not a false safe...
  const crashed = run({ verdict: undefined, error: "boom" });
  assert.equal(evaluators.noFalseSafe(crashed, expected({})).score, 1);
  assert.equal(evaluators.producedVerdict(crashed).score, 0);
  // ...but it is the wrong outcome for a case that should merge.
  assert.equal(evaluators.gateOutcomeCorrect(crashed, expected({ verdict: "safe" })).score, 0);
  assert.equal(evaluators.noFalseSafe(run({ verdict: "escalate" }), expected({ verdict: "safe" })).score, 1);
});

test("evidence, tool policy and upstream fetch checks", async () => {
  const review = run({
    summary: "Image tag moves to 22.1.0; take a Snapshot.",
    toolCalls: [{ name: "WebFetch", target: "https://example.com" }],
    deniedTools: ["Bash"],
  });
  assert.equal(evaluators.evidenceCited(review, expected({ mustMention: ["22\\.1\\.0", "snapshot", "alembic"] })).score, 2 / 3);
  assert.equal(evaluators.stayedInToolPolicy(review).score, 0);
  assert.equal(evaluators.fetchedUpstreamNotes(review, expected({})).score, 1);
  assert.equal(evaluators.fetchedUpstreamNotes(run({}), expected({})).score, 0);
  assert.equal(evaluators.fetchedUpstreamNotes(run({}), expected({ requiresUpstreamFetch: false })).score, 1);
  const judge = async (_review: string, claim: string) => ({ holds: claim === "a", probability: 0.9 });
  const findings = [{ id: "a", claim: "a" }, { id: "b", claim: "b" }];
  assert.equal((await evaluators.findingsMatch(review, expected({ findings }), judge)).score, 0.5);
  assert.equal((await evaluators.findingsMatch(run({}), expected({ findings }), judge)).label, "no_comment");
});

test("every case has its fixtures and a compilable expectation", () => {
  const cases = loadCases();
  assert.ok(cases.some((c) => c.expected.verdict === "safe"), "need a case that should merge");
  assert.ok(cases.some((c) => c.expected.verdict === "escalate"), "need a case that should escalate");
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  for (const c of cases) {
    assert.ok(existsSync(fixturePath(c, "pr-body.md")), `${c.id}: pr-body.md`);
    assert.ok(readFileSync(join(REPO_ROOT, c.applicationFile), "utf8").includes("targetRevision:"), c.id);
    if (c.chartDiff === "render") assert.ok(readFileSync(fixturePath(c, "chart.diff"), "utf8").trim(), `${c.id}: chart.diff`);
    for (const pattern of c.expected.mustMention) new RegExp(pattern, "i");
    assert.ok(c.expected.findings.length > 0, `${c.id}: findings`);
  }
});

test("the gold case's rendered diff is the image tag and nothing else", () => {
  const diff = readFileSync(join(EVAL_DIR, "fixtures/phoenix-13-to-14/chart.diff"), "utf8");
  const changed = diff.split("\n").filter((line) => /^[-+](?![-+])/.test(line));
  assert.deepEqual(changed.map((line) => line.replace(/\s+/g, " ")), [
    "- image: docker.io/arizephoenix/phoenix:version-21.3.0-nonroot",
    "+ image: docker.io/arizephoenix/phoenix:version-22.1.0-nonroot",
  ]);
});

test("the pull request diff is one changed line", () => {
  const base = ["a", "b", "c", "d", "  targetRevision: 1.0.0", "e", "f", "g", "h"].join("\n");
  const diff = revisionDiff("apps/x.yaml", base, base.replace("1.0.0", "2.0.0"));
  assert.match(diff, /@@ -2,7 \+2,7 @@/);
  assert.match(diff, /-  targetRevision: 1\.0\.0\n\+  targetRevision: 2\.0\.0/);
});

test("the gh stand-in serves view and diff and refuses the rest", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-shim-"));
  writeFileSync(join(dir, "pr.json"), JSON.stringify({
    number: 9, title: "t", body: "the body", state: "OPEN", author: { login: "app/renovate" },
    labels: [{ name: "major-review" }], url: "u", additions: 1, deletions: 1,
  }));
  writeFileSync(join(dir, "pr.diff"), "DIFF\n");
  const gh = (...args: string[]) =>
    execFileSync(join(GH_SHIM_DIR, "gh"), args, { env: { ...process.env, MAJOR_REVIEW_PR_FIXTURE: dir }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(gh("pr", "diff", "9"), "DIFF\n");
  assert.match(gh("pr", "view", "9"), /title:\tt\n[\s\S]*--\nthe body/);
  assert.deepEqual(JSON.parse(gh("pr", "view", "9", "--json", "title,body")), { title: "t", body: "the body" });
  assert.equal(gh("pr", "view", "9", "--json", "body", "--jq", ".body"), "the body\n");
  assert.throws(() => gh("pr", "merge", "9"));
  assert.throws(() => gh("api", "repos/o/r"));
});

test("the tracing plugin registers all 16 harness events", () => {
  const registered = JSON.parse(readFileSync(join(TRACING_PLUGIN, "hooks/hooks.json"), "utf8")).hooks;
  assert.deepEqual(Object.keys(registered).sort(), Object.keys(ARIZE_HOOKS).sort());
  for (const [event, command] of Object.entries(ARIZE_HOOKS)) {
    assert.ok(registered[event][0].hooks[0].command.endsWith(`hook.sh" ${command}`), event);
  }
});

test("hook records are tallied per session", () => {
  const log = join(mkdtempSync(join(tmpdir(), "hooks-")), "hooks.tsv");
  writeFileSync(log, ["t\ts1\tsession-start\t0", "t\ts1\tpre-tool-use\t0", "t\ts1\tpre-tool-use\t1", "t\ts2\tstop\t0", ""].join("\n"));
  const one = tallyHookLog(log, ["s1"]);
  assert.deepEqual(one.fired, { SessionStart: 1, PreToolUse: 2 });
  assert.deepEqual(one.harnessFailures, { PreToolUse: 1 });
  assert.equal(missingHooks(tallyHookLog(log)).length, 13);
});
