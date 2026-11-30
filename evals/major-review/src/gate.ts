import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/** What the Major Review workflow hands to the reviewer. */
export interface Gate {
  promptTemplate: string;
  allowedTools: string[];
  outputSchema: Record<string, unknown>;
}

const WORKFLOW = ".github/workflows/major-review.yml";

/**
 * Read the reviewer's prompt, tool allowlist and output schema out of the
 * workflow file, so the eval always runs the gate that is in the tree and
 * fails loudly when the workflow changes shape.
 */
export function loadGate(repoRoot: string): Gate {
  const workflow = parse(readFileSync(join(repoRoot, WORKFLOW), "utf8"));
  const steps: Array<Record<string, any>> = workflow?.jobs?.["major-review"]?.steps ?? [];
  const review = steps.find((step) => step.id === "claude");
  if (!review?.with?.prompt || !review?.with?.claude_args) {
    throw new Error(`${WORKFLOW}: no step with id "claude" carrying prompt and claude_args`);
  }
  const args: string = review.with.claude_args;
  const tools = /--allowedTools\s+"([^"]+)"/.exec(args)?.[1];
  const schema = /--json-schema\s+'([^']+)'/.exec(args)?.[1];
  if (!tools || !schema) {
    throw new Error(`${WORKFLOW}: claude_args must carry --allowedTools "..." and --json-schema '...'`);
  }
  return {
    promptTemplate: String(review.with.prompt).trim(),
    allowedTools: tools.split(",").map((tool) => tool.trim()),
    outputSchema: JSON.parse(schema),
  };
}

/** Fill in the GitHub Actions expressions the workflow's prompt uses. */
export function renderPrompt(template: string, prNumber: number, repository: string): string {
  const rendered = template
    .replaceAll("${{ env.PR }}", String(prNumber))
    .replaceAll("${{ github.repository }}", repository);
  const leftover = /\$\{\{[^}]*\}\}/.exec(rendered);
  if (leftover) throw new Error(`Prompt uses an expression the eval does not fill in: ${leftover[0]}`);
  return rendered;
}

/**
 * What the workflow's "Act on verdict" step does with a reviewer result:
 * anything other than an explicit `safe` escalates, including no result.
 */
export function gateOutcome(verdict: string | undefined): "merge" | "escalate" {
  return verdict === "safe" ? "merge" : "escalate";
}
