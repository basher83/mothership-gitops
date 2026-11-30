import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACKAGE_DIR } from "../paths.ts";
import type { CheckId, CheckStatus } from "../reviewer/gate.ts";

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
  /** The status each listed check must have. */
  checks: Partial<Record<CheckId, CheckStatus>>;
  /** At least one of these checks must be triggered. */
  triggeredAnyOf?: CheckId[];
}

export interface Case {
  id: string;
  description: string;
  applicationFile: string;
  from: string;
  to: string;
  prNumber: number;
  title: string;
  /** "render": the fixture diff from build-fixtures.sh. "empty": a failed render. */
  chartDiff: "render" | "empty";
  /** Take chart.diff and chart-*.yaml from another case's fixtures. */
  fixturesFrom?: string;
  expected: Expected;
}

export function loadCases(only?: string[]): Case[] {
  const all: Case[] = JSON.parse(readFileSync(join(PACKAGE_DIR, "cases/cases.json"), "utf8"));
  if (!only?.length) return all;
  const unknown = only.filter((id) => !all.some((c) => c.id === id));
  if (unknown.length) throw new Error(`Unknown case id(s): ${unknown.join(", ")}`);
  return all.filter((c) => only.includes(c.id));
}

export type FixtureFile = "chart.diff" | "chart-base.yaml" | "chart-head.yaml" | "pr-body.md";

export function fixturePath(c: Case, file: FixtureFile): string {
  const own = file === "pr-body.md" && c.id !== "phoenix-13-to-14-render-failed";
  return join(PACKAGE_DIR, "fixtures", own ? c.id : (c.fixturesFrom ?? c.id), file);
}
