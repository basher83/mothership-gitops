import { createClient, type PhoenixClient } from "@arizeai/phoenix-client";
import { addSessionAnnotation, getSession } from "@arizeai/phoenix-client/sessions";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HEAD_COMMIT, REPO } from "../paths.ts";

const HARNESS_CONFIG = join(homedir(), ".arize/harness/config.json");

/**
 * A client for the Phoenix the Arize harness already writes to. Environment
 * variables win; otherwise the endpoint and key are read (never written) from
 * the harness config, so the eval and the hook traces land on the same server.
 */
export function phoenixClient(): { client: PhoenixClient; endpoint: string } {
  let endpoint = process.env.PHOENIX_ENDPOINT ?? process.env.PHOENIX_COLLECTOR_ENDPOINT;
  let apiKey = process.env.PHOENIX_API_KEY;
  if ((!endpoint || !apiKey) && existsSync(HARNESS_CONFIG)) {
    const harness = JSON.parse(readFileSync(HARNESS_CONFIG, "utf8"))?.harnesses?.["claude-code"];
    // Only reuse the harness's key for the harness's own server.
    if (!endpoint || endpoint === harness?.endpoint) apiKey ??= harness?.api_key;
    endpoint ??= harness?.endpoint;
  }
  if (!endpoint) {
    throw new Error(`No Phoenix endpoint: set PHOENIX_ENDPOINT or configure claude-code in ${HARNESS_CONFIG}`);
  }
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined;
  return { client: createClient({ options: { baseUrl: endpoint, headers } }), endpoint };
}

/**
 * Tell runs apart inside the one trace project by annotating the session.
 * The harness's OTEL_RESOURCE_ATTRIBUTES tagging does not reach the spans its
 * transcript renderer emits, so the tag is written from here instead.
 *
 * Returns undefined on success, or why the session could not be tagged.
 */
export async function tagSession(
  client: PhoenixClient,
  sessionId: string,
  tag: { kind: "review" | "hooks-probe"; run: string; subject: string; verdict?: string; model?: string },
): Promise<string | undefined> {
  try {
    await addSessionAnnotation({
      client,
      sync: true,
      sessionAnnotation: {
        sessionId,
        name: "major_review_eval",
        label: tag.subject,
        annotatorKind: "CODE",
        identifier: tag.run,
        metadata: {
          kind: tag.kind,
          run: tag.run,
          repo: REPO,
          commit: HEAD_COMMIT,
          ...(tag.model ? { model: tag.model } : {}),
          ...(tag.verdict ? { verdict: tag.verdict } : {}),
        },
      },
    });
    return undefined;
  } catch (error) {
    return String(error).slice(0, 200);
  }
}

/** How many traces Phoenix holds for a Claude session id; 0 when it has none. */
export async function tracesInPhoenix(client: PhoenixClient, sessionId: string): Promise<number> {
  try {
    const session = await getSession({ client, sessionId });
    return session.traces.length;
  } catch (error) {
    if (/404|not found/i.test(String(error))) return 0;
    throw error;
  }
}
