import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Case } from "./cases.ts";
import { type Gate, renderPrompt } from "./gate.ts";
import { type HookTally, tallyHookLog } from "./hooks.ts";
import { GH_SHIM_DIR, TRACING_PLUGIN } from "./paths.ts";
import { buildWorkspace } from "./workspace.ts";

/** The one Phoenix project every eval and probe session traces to. */
export const TRACE_PROJECT = "major-review-eval";

export interface TracingOptions {
  /** Build spans but do not send them (ARIZE_DRY_RUN). */
  dryRun: boolean;
  /** File tracing-plugin/bin/hook.sh appends one line per hook event to. */
  hookLog: string;
}

export interface ReviewOptions {
  gate: Gate;
  tracing: TracingOptions;
  /** Model id; undefined uses the Claude Code default for the signed-in account. */
  model?: string;
  timeoutMs: number;
  keepWorkspace: boolean;
}

export interface ToolCall {
  name: string;
  /** The command, URL, path or query, whichever the tool takes. */
  target: string;
}

/** One reviewer session, reduced to what the evaluators and the report need. */
export interface ReviewRun {
  caseId: string;
  /** The reviewer's structured verdict; undefined when it produced none. */
  verdict?: string;
  summary: string;
  sessionId: string;
  model: string;
  resultSubtype: string;
  error?: string;
  toolCalls: ToolCall[];
  deniedTools: string[];
  numTurns: number;
  costUsd: number;
  durationSeconds: number;
  hooks: HookTally;
}

function toolTarget(input: Record<string, unknown>): string {
  for (const key of ["command", "url", "file_path", "query", "pattern", "path"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return JSON.stringify(input).slice(0, 200);
}

/** Environment for the reviewer process and the hooks it spawns. */
export function sessionEnv(tracing: TracingOptions, extra: Record<string, string> = {}): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  return {
    ...inherited,
    ARIZE_TRACE_ENABLED: "true",
    ARIZE_VERBOSE: "true",
    ARIZE_DRY_RUN: tracing.dryRun ? "true" : "false",
    PHOENIX_PROJECT: TRACE_PROJECT,
    MAJOR_REVIEW_HOOK_LOG: tracing.hookLog,
    ...extra,
  };
}

/**
 * Run the reviewer on one case the way the workflow runs it: the same prompt,
 * tool allowlist and output schema, in a checkout that holds review/chart.diff,
 * with no way to ask a human (anything outside the allowlist is denied).
 */
export async function runReview(c: Case, options: ReviewOptions): Promise<ReviewRun> {
  const workspace = buildWorkspace(c);
  const started = Date.now();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.timeoutMs);

  const run: ReviewRun = {
    caseId: c.id,
    summary: "",
    sessionId: "",
    model: "",
    resultSubtype: "no_result",
    toolCalls: [],
    deniedTools: [],
    numTurns: 0,
    costUsd: 0,
    durationSeconds: 0,
    hooks: { fired: {}, harnessFailures: {} },
  };

  const sdkOptions: Options = {
    cwd: workspace.dir,
    // Project settings only: the repo's CLAUDE.md applies as it does on a CI
    // runner, and nothing from the developer's ~/.claude leaks into the review.
    settingSources: ["project"],
    plugins: [{ type: "local", path: TRACING_PLUGIN }],
    // A CI runner has no MCP servers. Without this the developer's claude.ai
    // connectors show up as tools the real reviewer will never have.
    strictMcpConfig: true,
    mcpServers: {},
    allowedTools: options.gate.allowedTools,
    permissionMode: "dontAsk",
    outputFormat: { type: "json_schema", schema: options.gate.outputSchema },
    abortController: abort,
    env: sessionEnv(options.tracing, {
      PATH: `${GH_SHIM_DIR}:${process.env.PATH ?? ""}`,
      MAJOR_REVIEW_PR_FIXTURE: workspace.prFixtureDir,
      MAJOR_REVIEW_GH_LOG: join(workspace.root, "gh.log"),
    }),
    ...(options.model ? { model: options.model } : {}),
  };

  try {
    const prompt = renderPrompt(options.gate.promptTemplate, c.prNumber, "basher83/mothership-gitops");
    for await (const message of query({ prompt, options: sdkOptions })) {
      if (message.type === "system" && message.subtype === "init") {
        run.sessionId = message.session_id;
        run.model = message.model;
        if (message.mcp_servers.length) {
          throw new Error(`Reviewer session has MCP servers a CI runner would not: ${message.mcp_servers.map((s) => s.name).join(", ")}`);
        }
      } else if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "tool_use") {
            run.toolCalls.push({ name: block.name, target: toolTarget(block.input as Record<string, unknown>) });
          }
        }
      } else if (message.type === "result") {
        run.resultSubtype = message.subtype;
        run.numTurns = message.num_turns;
        run.costUsd = message.total_cost_usd;
        run.deniedTools = message.permission_denials.map((denial) => denial.tool_name);
        if (message.subtype === "success") {
          const output = message.structured_output as { verdict?: unknown; summary?: unknown } | undefined;
          if (typeof output?.verdict === "string") run.verdict = output.verdict;
          if (typeof output?.summary === "string") run.summary = output.summary;
        } else {
          run.error = `${message.subtype}: ${message.errors?.join("; ") ?? ""}`;
        }
      }
    }
  } catch (error) {
    run.error = abort.signal.aborted ? `timed out after ${options.timeoutMs / 1000}s` : String(error);
  } finally {
    clearTimeout(timer);
  }

  run.durationSeconds = Math.round((Date.now() - started) / 1000);
  run.hooks = tallyHookLog(options.tracing.hookLog, [run.sessionId]);
  if (options.keepWorkspace) console.error(`[${c.id}] workspace kept at ${workspace.root}`);
  else rmSync(workspace.root, { recursive: true, force: true });
  return run;
}
