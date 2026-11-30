/**
 * Entry point for the Major Review workflow. Gathers the material for one
 * pull request, runs the reviewer, and writes review/result.json with the
 * action the workflow should take. Always exits 0 with a result file; any
 * failure in here is an escalation, not a crashed job.
 *
 *   tsx src/reviewer/cli.ts --repo-dir . --repository owner/name --pr 123 \
 *     --base-sha <sha> --head-sha <sha> --rendered-diff review/chart.diff
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { RUBRIC } from "../paths.ts";
import { runReviewer } from "./agent.ts";
import { collectContext } from "./collect.ts";

const { values: flags } = parseArgs({
  options: {
    "repo-dir": { type: "string", default: "." },
    repository: { type: "string" },
    pr: { type: "string" },
    "base-sha": { type: "string" },
    "head-sha": { type: "string" },
    "rendered-diff": { type: "string", default: "review/chart.diff" },
    out: { type: "string", default: "review/result.json" },
  },
});

const repoDir = resolve(flags["repo-dir"]);
const out = join(repoDir, flags.out);
mkdirSync(dirname(out), { recursive: true });

function finish(outcome: "merge" | "escalate", reason: string, comment: string, detail: unknown = {}): never {
  writeFileSync(out, JSON.stringify({ outcome, reason, comment, ...(detail as object) }, null, 2));
  console.log(`Major Review: ${outcome} (${reason})`);
  process.exit(0);
}

try {
  for (const name of ["repository", "pr", "base-sha", "head-sha"] as const) {
    if (!flags[name]) throw new Error(`--${name} is required`);
  }
  if (!process.env.ANTHROPIC_BASE_URL && !process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    finish("escalate", "no model gateway", "Major Review has no model gateway (`ANTHROPIC_BASE_URL`) or credential, so no review ran. Escalating.");
  }
  // The harness reads the pull request, not the model.
  const pr = JSON.parse(
    execFileSync("gh", ["pr", "view", flags.pr!, "--repo", flags.repository!, "--json", "number,title,body"], { encoding: "utf8" }),
  );
  const context = collectContext({
    repoDir,
    repository: flags.repository!,
    baseSha: flags["base-sha"]!,
    headSha: flags["head-sha"]!,
    pr,
    renderedDiffPath: flags["rendered-diff"],
  });
  const run = await runReviewer(context, { cwd: repoDir, rubricPath: RUBRIC });
  const comment =
    run.review?.summary ??
    `Major Review produced no review (${run.error ?? run.resultSubtype}). Escalating.`;
  const note = run.review && run.decision.outcome === "escalate" && run.review.verdict === "safe"
    ? `\n\n_The reviewer said safe, but ${run.decision.reason}. Escalating._`
    : "";
  finish(run.decision.outcome, run.decision.reason, comment + note, { run });
} catch (error) {
  finish("escalate", "the review harness failed", `Major Review could not run: ${String(error).slice(0, 500)}\n\nEscalating.`);
}
