import { existsSync, readFileSync } from "node:fs";

/** The 16 events the Arize harness registers; tracing-plugin/hooks/hooks.json mirrors this. */
export const ARIZE_HOOKS = {
  SessionStart: "session-start",
  SessionEnd: "session-end",
  UserPromptSubmit: "user-prompt-submit",
  UserPromptExpansion: "user-prompt-expansion",
  PreToolUse: "pre-tool-use",
  PostToolUse: "post-tool-use",
  PostToolUseFailure: "post-tool-use-failure",
  Stop: "stop",
  StopFailure: "stop-failure",
  SubagentStart: "subagent-start",
  SubagentStop: "subagent-stop",
  Notification: "notification",
  PermissionRequest: "permission-request",
  PermissionDenied: "permission-denied",
  PreCompact: "pre-compact",
  PostCompact: "post-compact",
} as const;

export type ArizeHook = keyof typeof ARIZE_HOOKS;

export interface HookTally {
  /** Times each event's command hook ran. */
  fired: Partial<Record<ArizeHook, number>>;
  /** Events whose arize-harness process exited non-zero, with the count. */
  harnessFailures: Partial<Record<ArizeHook, number>>;
}

/** Tally tracing-plugin/bin/hook.sh records, optionally for some sessions only. */
export function tallyHookLog(path: string, sessionIds?: string[]): HookTally {
  const tally: HookTally = { fired: {}, harnessFailures: {} };
  if (!existsSync(path)) return tally;
  const byCommand = new Map(Object.entries(ARIZE_HOOKS).map(([event, command]) => [command, event as ArizeHook]));
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const [, session, command, rc] = line.split("\t");
    const event = command && byCommand.get(command as (typeof ARIZE_HOOKS)[ArizeHook]);
    if (!event) continue;
    if (sessionIds && !sessionIds.includes(session ?? "")) continue;
    tally.fired[event] = (tally.fired[event] ?? 0) + 1;
    if (rc !== "0") tally.harnessFailures[event] = (tally.harnessFailures[event] ?? 0) + 1;
  }
  return tally;
}

export function missingHooks(tally: HookTally): ArizeHook[] {
  return (Object.keys(ARIZE_HOOKS) as ArizeHook[]).filter((event) => !tally.fired[event]);
}
