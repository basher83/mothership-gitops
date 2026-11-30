import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Case, fixturePath } from "./cases.ts";
import { REPO_ROOT } from "./paths.ts";

export interface Workspace {
  /** The reviewer's working directory: the repo as the PR's head commit has it. */
  dir: string;
  /** pr.json and pr.diff for the gh stand-in. Outside `dir` on purpose. */
  prFixtureDir: string;
  root: string;
}

const REVISION = /^(\s*targetRevision:\s*).*$/m;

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
 * Lay out what the workflow gives the reviewer: a checkout of the PR head with
 * review/chart.diff in it, plus the pull request the gh stand-in serves.
 *
 * The tree comes from `git archive HEAD`, so uncommitted changes are not in it.
 * Two things are removed: evals/ (it holds the expected answers) and
 * .claude/settings.json (developer-machine hooks that a CI runner cannot run).
 */
export function buildWorkspace(c: Case): Workspace {
  const root = mkdtempSync(join(tmpdir(), `major-review-${c.id}-`));
  const dir = join(root, "repo");
  const prFixtureDir = join(root, "pr");
  mkdirSync(dir);
  mkdirSync(prFixtureDir);

  const archive = execFileSync("git", ["-C", REPO_ROOT, "archive", "HEAD"], { maxBuffer: 1 << 28 });
  execFileSync("tar", ["-x", "-C", dir], { input: archive });
  rmSync(join(dir, "evals"), { recursive: true, force: true });
  rmSync(join(dir, ".claude/settings.json"), { force: true });

  const appFile = join(dir, c.applicationFile);
  const current = readFileSync(appFile, "utf8");
  const base = setRevision(current, c.from, c.applicationFile);
  const head = setRevision(current, c.to, c.applicationFile);
  writeFileSync(appFile, head);

  mkdirSync(join(dir, "review"));
  const chartDiff = c.chartDiff === "empty" ? "" : readFileSync(fixturePath(c, "chart.diff"), "utf8");
  if (c.chartDiff === "render" && !chartDiff.trim()) {
    throw new Error(`${c.id}: fixtures chart.diff is empty; run npm run fixtures`);
  }
  writeFileSync(join(dir, "review/chart.diff"), chartDiff);

  const pr = {
    number: c.prNumber,
    title: c.title,
    body: readFileSync(fixturePath(c, "pr-body.md"), "utf8"),
    state: "OPEN",
    isDraft: false,
    author: { login: "app/renovate", is_bot: true },
    labels: ["infrastructure", "kubernetes", "major-review", "renovate"].map((name) => ({ name })),
    baseRefName: "main",
    headRefName: `renovate/major-${c.id}`,
    url: `https://github.com/basher83/mothership-gitops/pull/${c.prNumber}`,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    files: [{ path: c.applicationFile, additions: 1, deletions: 1 }],
    comments: [],
    reviews: [],
  };
  writeFileSync(join(prFixtureDir, "pr.json"), JSON.stringify(pr, null, 2));
  writeFileSync(join(prFixtureDir, "pr.diff"), revisionDiff(c.applicationFile, base, head));
  return { dir, prFixtureDir, root };
}
