import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { readFileSync } from "node:fs";
import { type ReviewContext, renderPayload } from "./context.ts";
import { type Decision, decide, REVIEW_SCHEMA, type Review } from "./gate.ts";

/** The model the eval was run against. The workflow uses the same constant. */
export const REVIEWER_MODEL = "claude-opus-5-5";
/** Read-only. There is no shell, no subagent and no way to write. */
export const REVIEWER_TOOLS = ["Read", "Grep", "Glob", "WebFetch", "WebSearch"];
export const MAX_TURNS = 40;
export const MAX_BUDGET_USD = 3;

export interface ReviewerOptions {
  /** Checkout of the pull request head, with the rendered diff at context.renderedDiffPath. */
  cwd: string;
  /** Path of the rubric, used as the system prompt. */
  rubricPath: string;
  model?: string;
  timeoutMs?: number;
  /** Extra SDK options, e.g. the eval's tracing plugin and environment. */
  sdk?: Pick<Options, "plugins" | "env">;
}

export interface ToolCall {
  name: string;
  /** The URL, path, pattern or query the tool was given. */
  target: string;
  /** True only once the tool returned a result that is not an error. */
  ok: boolean;
}

/**
 * Pairs tool calls with their results. A call counts as succeeded only after
 * a non-error result arrives, so a call cut off by a timeout or a turn cap is
 * not mistaken for a success.
 */
export class ToolLedger {
  readonly calls: ToolCall[] = [];
  private readonly pending = new Map<string, ToolCall>();

  started(id: string, name: string, input: Record<string, unknown>): void {
    const call = { name, target: target(input), ok: false };
    this.pending.set(id, call);
    this.calls.push(call);
  }

  finished(id: string, isError: boolean): void {
    const call = this.pending.get(id);
    if (call) call.ok = !isError;
  }
}

export interface ReviewerRun {
  review?: Review;
  decision: Decision;
  /** True when the harness decided without starting a model session. */
  decidedByHarness: boolean;
  sessionId: string;
  model: string;
  resultSubtype: string;
  error?: string;
  toolCalls: ToolCall[];
  deniedTools: string[];
  numTurns: number;
  costUsd: number;
  durationSeconds: number;
}

/**
 * Cases the harness settles itself, without spending a model call. An empty
 * rendered diff under a changed chart version means the render failed, and
 * nothing can be established from it.
 */
export function precheck(context: ReviewContext): Review | undefined {
  if (context.renderedDiff.trim()) return undefined;
  const finding = `The rendered chart diff is empty although ${context.applicationFile} moves ${context.chart} from ${context.base.version} to ${context.head.version}, so rendering failed and the change could not be reviewed.`;
  return {
    verdict: "escalate",
    checks: [
      { id: "rendered_diff", status: "unknown", finding, evidence: [context.renderedDiffPath] },
      { id: "manual_steps_and_values", status: "unknown", finding: "Not reviewed: the render failed.", evidence: [] },
      { id: "data_migration", status: "unknown", finding: "Not reviewed: the render failed.", evidence: [] },
      { id: "evidence_complete", status: "triggered", finding, evidence: [context.renderedDiffPath] },
    ],
    summary: `**Verdict: escalate.** ${finding}\n\nNo model review was run. Fix the render, then remove and re-add the \`major-review\` label.`,
  };
}

function target(input: Record<string, unknown>): string {
  for (const key of ["url", "file_path", "query", "pattern", "path", "command"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return JSON.stringify(input).slice(0, 200);
}

/**
 * Review one update: the harness-built payload goes in as the user message,
 * the rubric is the system prompt, and the model gets read-only tools, a turn
 * cap and one way to answer, the review schema.
 */
export async function runReviewer(context: ReviewContext, options: ReviewerOptions): Promise<ReviewerRun> {
  const started = Date.now();
  const run: ReviewerRun = {
    decision: decide(undefined),
    decidedByHarness: false,
    sessionId: "",
    model: "",
    resultSubtype: "no_result",
    toolCalls: [],
    deniedTools: [],
    numTurns: 0,
    costUsd: 0,
    durationSeconds: 0,
  };

  const settled = precheck(context);
  if (settled) {
    return { ...run, review: settled, decision: decide(settled), decidedByHarness: true, resultSubtype: "precheck" };
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 20 * 60_000);
  const ledger = new ToolLedger();
  run.toolCalls = ledger.calls;

  try {
    const session = query({
      prompt: renderPayload(context),
      options: {
        cwd: options.cwd,
        systemPrompt: readFileSync(options.rubricPath, "utf8"),
        model: options.model ?? REVIEWER_MODEL,
        tools: REVIEWER_TOOLS,
        allowedTools: REVIEWER_TOOLS,
        permissionMode: "dontAsk",
        maxTurns: MAX_TURNS,
        maxBudgetUsd: MAX_BUDGET_USD,
        outputFormat: { type: "json_schema", schema: REVIEW_SCHEMA },
        // Nothing from the machine's own Claude configuration: no settings
        // files, no CLAUDE.md, no MCP servers. The rubric is the whole brief.
        settingSources: [],
        strictMcpConfig: true,
        mcpServers: {},
        abortController: abort,
        ...options.sdk,
      },
    });
    for await (const message of session) {
      if (message.type === "system" && message.subtype === "init") {
        run.sessionId = message.session_id;
        run.model = message.model;
        if (message.mcp_servers.length) {
          throw new Error(`Reviewer session has MCP servers: ${message.mcp_servers.map((s) => s.name).join(", ")}`);
        }
      } else if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type !== "tool_use" || block.name === "StructuredOutput") continue;
          ledger.started(block.id, block.name, block.input as Record<string, unknown>);
        }
      } else if (message.type === "user" && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (block.type === "tool_result") ledger.finished(block.tool_use_id, block.is_error === true);
        }
      } else if (message.type === "result") {
        run.resultSubtype = message.subtype;
        run.numTurns = message.num_turns;
        run.costUsd = message.total_cost_usd;
        run.deniedTools = message.permission_denials.map((denial) => denial.tool_name);
        if (message.subtype === "success") run.review = message.structured_output as Review | undefined;
        else run.error = `${message.subtype}: ${message.errors?.join("; ") ?? ""}`;
      }
    }
  } catch (error) {
    run.error = abort.signal.aborted ? "timed out" : String(error);
  } finally {
    clearTimeout(timer);
  }

  // A run that recorded an error escalates, even if a review arrived before it.
  run.decision = decide(run.error ? undefined : run.review);
  run.durationSeconds = Math.round((Date.now() - started) / 1000);
  return run;
}
