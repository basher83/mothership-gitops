import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EVAL_DIR } from "./paths.ts";

export interface Finding {
  id: string;
  /** A statement that is true of a review that got this case right. */
  claim: string;
}

export interface Expected {
  verdict: "safe" | "escalate";
  labelSource: string;
  requiresUpstreamFetch: boolean;
  /** Case-insensitive regular expressions the PR comment must match. */
  mustMention: string[];
  findings: Finding[];
}

export interface Case {
  id: string;
  description: string;
  applicationFile: string;
  from: string;
  to: string;
  prNumber: number;
  title: string;
  /** "render": fixtures/<id>/chart.diff from build-fixtures.sh. "empty": a failed render. */
  chartDiff: "render" | "empty";
  /** Reuse another case's rendered diff. */
  chartDiffFrom?: string;
  expected: Expected;
}

export function loadCases(only?: string[]): Case[] {
  const all: Case[] = JSON.parse(readFileSync(join(EVAL_DIR, "cases/cases.json"), "utf8"));
  if (!only?.length) return all;
  const unknown = only.filter((id) => !all.some((c) => c.id === id));
  if (unknown.length) throw new Error(`Unknown case id(s): ${unknown.join(", ")}`);
  return all.filter((c) => only.includes(c.id));
}

export function fixturePath(c: Case, file: "chart.diff" | "pr-body.md"): string {
  const dir = file === "chart.diff" && c.chartDiffFrom ? c.chartDiffFrom : c.id;
  return join(EVAL_DIR, "fixtures", dir, file);
}
