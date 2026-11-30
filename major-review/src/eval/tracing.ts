import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { TRACING_PLUGIN } from "../paths.ts";

/** The one Phoenix project every eval and probe session traces to. */
export const TRACE_PROJECT = "major-review-eval";

export interface TracingOptions {
  /** Build spans but do not send them (ARIZE_DRY_RUN). */
  dryRun: boolean;
  /** File tracing-plugin/bin/hook.sh appends one line per hook event to. */
  hookLog: string;
}

/** Environment for a traced session and the hooks it spawns. */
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

/** SDK options that make a session trace through the Arize harness. */
export function tracedSdkOptions(tracing: TracingOptions): Pick<Options, "plugins" | "env"> {
  return { plugins: [{ type: "local", path: TRACING_PLUGIN }], env: sessionEnv(tracing) };
}
