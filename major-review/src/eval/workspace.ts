import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { REPO_ROOT } from "../paths.ts";
import { chartMetadata } from "../reviewer/collect.ts";
import type { ReviewContext } from "../reviewer/context.ts";
import { type Case, fixturePath } from "./cases.ts";

export interface Workspace {
  /** The reviewer's working directory: the repo as the pull request's head commit has it. */
  dir: string;
  context: ReviewContext;
}

const REVISION = /^(\s*targetRevision:\s*).*$/m;
const RENDERED_DIFF_PATH = "review/chart.diff";

function setRevision(yaml: string, version: string, file: string): string {
  if (yaml.match(new RegExp(REVISION, "gm"))?.length !== 1) {
    throw new Error(`${file}: expected exactly one targetRevision`);
  }
  return yaml.replace(REVISION, `$1${version}`);
}

/** The Git diff Renovate's commit makes: one changed line with three lines of context. */
export function revisionDiff(file: string, base: string, head: string): string {
  const a = base.split("\n");
  const b = head.split("\n");
  const line = a.findIndex((text, i) => text !== b[i]);
  if (line < 0) throw new Error(`${file}: base and head are identical`);
  const start = Math.max(0, line - 3);
  const end = Math.min(a.length, line + 4);
  const body = [];
  for (let i = start; i < end; i++) {
    if (i === line) body.push(`-${a[i]}`, `+${b[i]}`);
    else body.push(` ${a[i]}`);
  }
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${start + 1},${end - start} +${start + 1},${end - start} @@`,
    ...body,
    "",
  ].join("\n");
}

/**
 * Build for one case what the workflow builds for a real pull request: a
 * checkout of the head commit holding the rendered diff, and the review
 * context the harness would have collected. The context comes from the case's
 * fixtures instead of Git, Helm and GitHub, so a run is repeatable.
 *
 * The tree is `git archive HEAD` (uncommitted changes are not in it) without
 * major-review/, which holds the expected answers.
 */
export function buildWorkspace(c: Case): Workspace {
  const dir = mkdtempSync(join(tmpdir(), `major-review-${c.id}-`));
  try {
    const archive = execFileSync("git", ["-C", REPO_ROOT, "archive", "HEAD"], { maxBuffer: 1 << 28 });
    execFileSync("tar", ["-x", "-C", dir], { input: archive });
    rmSync(join(dir, "major-review"), { recursive: true, force: true });

    const appFile = join(dir, c.applicationFile);
    const current = readFileSync(appFile, "utf8");
    const base = setRevision(current, c.from, c.applicationFile);
    const head = setRevision(current, c.to, c.applicationFile);
    writeFileSync(appFile, head);

    const renderedDiff = c.chartDiff === "empty" ? "" : readFileSync(fixturePath(c, "chart.diff"), "utf8");
    if (c.chartDiff === "render" && !renderedDiff.trim()) {
      throw new Error(`${c.id}: fixture chart.diff is empty; run npm run fixtures`);
    }
    mkdirSync(join(dir, "review"));
    writeFileSync(join(dir, RENDERED_DIFF_PATH), renderedDiff);

    const source = parse(head)?.spec?.source;
    return {
      dir,
      context: {
        repository: "basher83/mothership-gitops",
        pr: { number: c.prNumber, title: c.title, body: readFileSync(fixturePath(c, "pr-body.md"), "utf8") },
        baseSha: `eval-base-${c.id}`,
        headSha: `eval-head-${c.id}`,
        applicationFile: c.applicationFile,
        applicationYaml: head,
        chart: source.chart,
        chartRepo: source.repoURL,
        base: chartMetadata(readFileSync(fixturePath(c, "chart-base.yaml"), "utf8")),
        head: chartMetadata(readFileSync(fixturePath(c, "chart-head.yaml"), "utf8")),
        gitDiff: revisionDiff(c.applicationFile, base, head),
        renderedDiff,
        renderedDiffPath: RENDERED_DIFF_PATH,
        backupDoc: readFileSync(join(dir, "docs/backup-storage.md"), "utf8"),
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
