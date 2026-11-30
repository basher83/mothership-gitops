import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { ChartMetadata, ReviewContext } from "./context.ts";

const run = (command: string, args: string[], cwd?: string): string =>
  execFileSync(command, args, { cwd, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] });

/** Parse `helm show chart` output. */
export function chartMetadata(raw: string): ChartMetadata {
  const chart = parse(raw);
  if (!chart?.version) throw new Error("Chart.yaml has no version");
  return { version: String(chart.version), appVersion: String(chart.appVersion ?? "(none)"), raw };
}

/** Chart.yaml for a chart version, from a Helm repository or an OCI registry. */
export function showChart(repoUrl: string, chart: string, version: string): ChartMetadata {
  const source = /^https?:\/\//.test(repoUrl)
    ? ["--repo", repoUrl, chart]
    : [`oci://${repoUrl.replace(/^oci:\/\//, "")}/${chart}`];
  return chartMetadata(run("helm", ["show", "chart", "--version", version.replace(/^v/, ""), ...source]));
}

export interface CollectInput {
  /** Checkout of the pull request head. */
  repoDir: string;
  repository: string;
  baseSha: string;
  headSha: string;
  pr: { number: number; title: string; body: string };
  /** Path of the rendered diff, relative to repoDir. */
  renderedDiffPath: string;
}

/**
 * Gather a review's material from a checkout: which Application the commit
 * range changes, its chart at both versions, the Git diff, the rendered diff
 * and the backup doc. Throws when the range does not change exactly one
 * Application's targetRevision, because then this is not a single chart bump.
 */
export function collectContext(input: CollectInput): ReviewContext {
  // Compare from the merge base, so commits that reached the base branch after
  // the pull request was opened are not mistaken for part of it.
  const mergeBase = run("git", ["merge-base", input.baseSha, input.headSha], input.repoDir).trim();
  const range = `${mergeBase}..${input.headSha}`;
  const changed = run("git", ["diff", "--name-only", range, "--", "apps"], input.repoDir).split("\n").filter(Boolean);
  if (changed.length !== 1) {
    throw new Error(`Expected one changed file under apps/ in ${range}, found ${changed.length}: ${changed.join(", ")}`);
  }
  const applicationFile = changed[0]!;
  const at = (sha: string) => parse(run("git", ["show", `${sha}:${applicationFile}`], input.repoDir));
  const [baseApp, headApp] = [at(mergeBase), at(input.headSha)];
  const source = headApp?.spec?.source;
  if (!source?.chart || !source?.repoURL || !source?.targetRevision) {
    throw new Error(`${applicationFile} is not a Helm chart Application`);
  }
  if (baseApp?.spec?.source?.chart !== source.chart || baseApp?.spec?.source?.repoURL !== source.repoURL) {
    throw new Error(`${applicationFile}: chart or repoURL changes in ${range}; not a single chart bump`);
  }
  const from = String(baseApp?.spec?.source?.targetRevision ?? "");
  const to = String(source.targetRevision);
  if (!from || from === to) throw new Error(`${applicationFile}: targetRevision does not change in ${range}`);

  return {
    repository: input.repository,
    pr: input.pr,
    baseSha: input.baseSha,
    headSha: input.headSha,
    applicationFile,
    applicationYaml: run("git", ["show", `${input.headSha}:${applicationFile}`], input.repoDir),
    chart: source.chart,
    chartRepo: source.repoURL,
    base: showChart(source.repoURL, source.chart, from),
    head: showChart(source.repoURL, source.chart, to),
    gitDiff: run("git", ["diff", range, "--", applicationFile], input.repoDir),
    renderedDiff: readFileSync(join(input.repoDir, input.renderedDiffPath), "utf8"),
    renderedDiffPath: input.renderedDiffPath,
    backupDoc: run("git", ["show", `${input.headSha}:docs/backup-storage.md`], input.repoDir),
  };
}
