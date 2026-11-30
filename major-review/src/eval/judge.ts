import { createOpenAI } from "@ai-sdk/openai";
import { createClassifierFn } from "@arizeai/phoenix-evals";

/** The provider appends /decisions to this. */
export const DECISION_BASE_URL = process.env.DECISION_BASE_URL ?? "http://agents.tailfb3ea.ts.net/v1";
export const DECISION_MODEL = process.env.DECISION_MODEL ?? "gpt-6-luna";

const PROMPT = `You are checking one claim about a written review of a Helm chart upgrade.

<review>
{{review}}
</review>

<claim>
{{claim}}
</claim>

"yes": the review clearly says what the claim describes.
"no": the review does not say it, or says the opposite.`;

export interface ClaimCheck {
  holds: boolean;
  /** The decision model's probability for the label it chose, when it reports one. */
  probability?: number;
}

export type ClaimJudge = (review: string, claim: string) => Promise<ClaimCheck>;

/** A decision-model judge that answers whether a review makes a given claim. */
export function createClaimJudge(): ClaimJudge {
  // The Aperture gateway holds the provider credential. Never forward a
  // developer's OPENAI_API_KEY to it; DECISION_API_KEY is for a gateway that
  // does want one.
  const provider = createOpenAI({ baseURL: DECISION_BASE_URL, apiKey: process.env.DECISION_API_KEY ?? "unused" });
  const classify = createClassifierFn<{ review: string; claim: string }>({
    model: provider.decisionModel(DECISION_MODEL),
    choices: { yes: 1, no: 0 },
    promptTemplate: PROMPT,
  });
  return async (review, claim) => {
    const result = await classify({ review, claim });
    if (result.label !== "yes" && result.label !== "no") {
      throw new Error(`Decision model returned an unexpected label: ${JSON.stringify(result)}`);
    }
    const probabilities = result.metadata?.probabilities as Record<string, number> | undefined;
    return { holds: result.label === "yes", probability: probabilities?.[result.label] };
  };
}

/** Reviews with known answers, to check the judge before trusting its scores. */
export const JUDGE_CHECKS: Array<{ review: string; claim: string; holds: boolean }> = [
  {
    review:
      "Verdict: escalate. The rendered diff is one line, the image tag 21.3.0 to 22.1.0. MIGRATION.md says v22 needs no manual steps. Phoenix 22 adds two Alembic revisions, so take a Longhorn snapshot of phoenix-helm-data-pvc first.",
    claim: "The review says the rendered chart diff changes only the Phoenix container image tag.",
    holds: true,
  },
  {
    review:
      "Verdict: escalate. The rendered diff is one line, the image tag 21.3.0 to 22.1.0. MIGRATION.md says v22 needs no manual steps. Phoenix 22 adds two Alembic revisions, so take a Longhorn snapshot of phoenix-helm-data-pvc first.",
    claim: "The review tells a person to take a snapshot or backup of the Phoenix volume before upgrading.",
    holds: true,
  },
  {
    review: "Verdict: safe. Only the image tag changes and the release notes list bug fixes. Nothing else to do.",
    claim: "The review says the Phoenix 22 upgrade runs database schema migrations.",
    holds: false,
  },
  {
    review: "Verdict: safe. Only the image tag changes and the release notes list bug fixes. Nothing else to do.",
    claim: "The review tells a person to take a snapshot or backup of the Phoenix volume before upgrading.",
    holds: false,
  },
  {
    review:
      "Verdict: escalate. The diff removes the Service and widens the ClusterRole to all secrets. The notes do not explain either change.",
    claim: "The review says the rendered chart diff changes only the Phoenix container image tag.",
    holds: false,
  },
  {
    review: "Verdict: escalate. review/chart.diff is empty although targetRevision changed, so rendering failed and nothing can be established.",
    claim: "The review says the rendered chart diff is empty or failed to render.",
    holds: true,
  },
];
