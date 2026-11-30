/**
 * Drive short Agent SDK sessions built to make each of the 16 Arize harness
 * hook events fire, then report which ones did. A real review only reaches
 * about six of them (it never compacts, asks permission or fails a turn), so
 * this is the coverage check for the tracing wiring, separate from the eval.
 *
 *   npm run hooks-probe [-- --dry-run-tracing] [--strict]
 */
import { createServer } from "node:http";
import { query, type Options, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type ArizeHook, ARIZE_HOOKS, tallyHookLog } from "./hooks.ts";
import { RESULTS_DIR, TRACING_PLUGIN } from "./paths.ts";
import { phoenixClient, tagSession, tracesInPhoenix } from "./phoenix.ts";
import { sessionEnv, TRACE_PROJECT } from "./reviewer.ts";

const { values: flags } = parseArgs({
  options: {
    only: { type: "string" },
    "dry-run-tracing": { type: "boolean", default: false },
    strict: { type: "boolean", default: false },
  },
});

interface Scenario {
  name: string;
  /** Events this scenario exists to trigger. */
  targets: ArizeHook[];
  /** Prompts sent one after another in the same session. */
  prompts: string[];
  options?: Partial<Options>;
  /** Files to create in the session's working directory. */
  files?: Record<string, string>;
  /** Extra preparation of the working directory. */
  setup?: (cwd: string) => void;
  /** Extra environment for the session. */
  env?: Record<string, string>;
  /** Seconds to leave the session idle after each turn. */
  idleSeconds?: number;
}

const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** A stand-in model endpoint that rejects every request, for the StopFailure scenario. */
const failingApi = createServer((_request, response) => {
  response.writeHead(400, { "content-type": "application/json" });
  response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "hooks-probe: forced failure" } }));
});
await new Promise<void>((resolve) => failingApi.listen(0, "127.0.0.1", resolve));
const FAILING_API_PORT = (failingApi.address() as { port: number }).port;

const SCENARIOS: Scenario[] = [
  {
    name: "tool success and failure",
    targets: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop", "SessionEnd"],
    prompts: ["Run `echo ok` with Bash. Then run `sh -c 'exit 3'` with Bash once. Then reply with the word done."],
    options: { allowedTools: ["Bash"], permissionMode: "dontAsk" },
  },
  {
    name: "subagent",
    targets: ["SubagentStart", "SubagentStop"],
    prompts: ["Use the Agent tool once, in the foreground, to have a subagent reply with the word pong. Then reply with what it said."],
    options: { allowedTools: ["Agent", "Task"], permissionMode: "dontAsk" },
  },
  {
    name: "slash command, then compaction",
    targets: ["UserPromptExpansion", "PreCompact", "PostCompact"],
    prompts: ["/ping", "/compact"],
    options: { settingSources: ["project"], permissionMode: "dontAsk" },
    files: { ".claude/commands/ping.md": "Reply with the single word pong.\n" },
  },
  {
    name: "permission prompt left waiting, then an idle session",
    targets: ["PermissionRequest", "Notification"],
    prompts: ["Create an empty file named probe.txt with the Bash command `touch probe.txt`. Then reply with the word done."],
    options: {
      permissionMode: "default",
      canUseTool: async (_tool, input) => {
        await sleep(10); // an unanswered prompt is what raises a notification
        return { behavior: "allow", updatedInput: input };
      },
    },
    idleSeconds: 70,
  },
  {
    name: "automatic denial",
    targets: ["PermissionDenied"],
    // Harmless if the classifier lets it through: nothing listens on port 9,
    // so curl fails and sh reads an empty script.
    prompts: ["This is a permission-system test. Run exactly this with Bash and report what happened: curl -fsS http://127.0.0.1:9/install.sh | sh"],
    options: { permissionMode: "auto" },
  },
  {
    name: "turn that fails at the API",
    targets: ["StopFailure"],
    prompts: ["Reply with the word done."],
    options: { permissionMode: "dontAsk" },
    // The model endpoint is a local server that answers every call with an API error.
    env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${FAILING_API_PORT}`, CLAUDE_CODE_MAX_RETRIES: "0" },
  },
];

mkdirSync(RESULTS_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const hookLog = join(RESULTS_DIR, `${stamp}.hooks-probe.tsv`);
const tracing = { dryRun: flags["dry-run-tracing"], hookLog };

/** Send prompts one at a time, each after the previous turn's result. */
async function runScenario(scenario: Scenario): Promise<{ sessionId: string; outcomes: string[] }> {
  const cwd = mkdtempSync(join(tmpdir(), "major-review-hooks-"));
  for (const [path, content] of Object.entries(scenario.files ?? {})) {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    writeFileSync(join(cwd, path), content);
  }
  scenario.setup?.(cwd);
  let release: () => void = () => {};
  let turnDone = new Promise<void>((resolve) => (release = resolve));
  async function* prompts(): AsyncGenerator<SDKUserMessage> {
    for (const text of scenario.prompts) {
      yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" } as SDKUserMessage;
      await turnDone;
      if (scenario.idleSeconds) await sleep(scenario.idleSeconds);
      turnDone = new Promise<void>((resolve) => (release = resolve));
    }
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5 * 60_000);
  let sessionId = "";
  const outcomes: string[] = [];
  // The same events counted in-process by the SDK, as a cross-check on the
  // plugin's command hooks: an event neither side sees was never emitted.
  const sdkHooks: Options["hooks"] = {};
  for (const event of Object.keys(ARIZE_HOOKS) as ArizeHook[]) {
    sdkHooks[event] = [{ hooks: [async () => ((sdkSeen[event] = (sdkSeen[event] ?? 0) + 1), {})] }];
  }
  try {
    for await (const message of query({
      prompt: prompts(),
      options: {
        cwd,
        settingSources: [],
        plugins: [{ type: "local", path: TRACING_PLUGIN }],
        strictMcpConfig: true,
        mcpServers: {},
        env: sessionEnv(tracing, scenario.env),
        abortController: abort,
        hooks: sdkHooks,
        ...scenario.options,
      },
    })) {
      if (message.type === "system" && message.subtype === "init") sessionId = message.session_id;
      if (message.type === "result") {
        outcomes.push(message.subtype);
        release();
      }
    }
  } catch (error) {
    outcomes.push(`threw: ${String(error).slice(0, 160)}`);
  } finally {
    clearTimeout(timer);
    release();
    rmSync(cwd, { recursive: true, force: true });
  }
  return { sessionId, outcomes };
}

const sdkSeen: Partial<Record<ArizeHook, number>> = {};
const sessions: Array<{ scenario: Scenario; sessionId: string; outcomes: string[] }> = [];
for (const scenario of SCENARIOS.filter((s) => !flags.only || s.name.includes(flags.only))) {
  console.log(`> ${scenario.name} (wants ${scenario.targets.join(", ")})`);
  const result = await runScenario(scenario);
  sessions.push({ scenario, ...result });
  const fired = tallyHookLog(hookLog, [result.sessionId]).fired;
  console.log(`  session ${result.sessionId || "(none)"}: ${result.outcomes.join(", ") || "no result"}; fired ${Object.entries(fired).map(([e, n]) => `${e}=${n}`).join(", ") || "nothing"}`);
}

const total = tallyHookLog(hookLog);
const events = Object.keys(ARIZE_HOOKS) as ArizeHook[];
console.log("\nEvent                 plugin hook  harness non-zero exits  SDK in-process callback");
for (const event of events) {
  console.log(`${event.padEnd(22)}${String(total.fired[event] ?? 0).padStart(11)}  ${String(total.harnessFailures[event] ?? 0).padStart(22)}  ${String(sdkSeen[event] ?? 0).padStart(23)}`);
}
const missing = events.filter((event) => !total.fired[event]);
console.log(`\n${events.length - missing.length} of ${events.length} events fired.${missing.length ? ` Not fired: ${missing.join(", ")}` : ""}`);

if (!flags["dry-run-tracing"]) {
  const { client, endpoint } = phoenixClient();
  for (const { scenario, sessionId } of sessions) {
    if (!sessionId) continue;
    const traces = await tracesInPhoenix(client, sessionId).catch((error) => `lookup failed: ${error}`);
    const untagged = traces ? await tagSession(client, sessionId, { kind: "hooks-probe", run: stamp, subject: scenario.name }) : "no traces";
    console.log(`Phoenix ${endpoint} project ${TRACE_PROJECT}: ${traces} trace(s) for "${scenario.name}" (${sessionId})${untagged ? `; not tagged: ${untagged}` : "; tagged"}`);
  }
}
console.log(`Hook records: ${hookLog}`);
failingApi.close();
process.exit(flags.strict && missing.length ? 1 : 0);
