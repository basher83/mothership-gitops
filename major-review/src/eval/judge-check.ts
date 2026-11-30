import { createClaimJudge, DECISION_BASE_URL, DECISION_MODEL, JUDGE_CHECKS } from "./judge.ts";

/** Run the judge on reviews with known answers. Returns how many it got right. */
export async function checkJudge(log: (line: string) => void = console.log): Promise<{ right: number; total: number }> {
  const judge = createClaimJudge();
  let right = 0;
  for (const check of JUDGE_CHECKS) {
    const got = await judge(check.review, check.claim);
    const ok = got.holds === check.holds;
    if (ok) right += 1;
    log(`${ok ? "ok  " : "FAIL"} want=${check.holds} got=${got.holds} p=${got.probability?.toFixed(2) ?? "?"}  ${check.claim}`);
  }
  return { right, total: JUDGE_CHECKS.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`Decision judge ${DECISION_MODEL} at ${DECISION_BASE_URL}/decisions`);
  const { right, total } = await checkJudge();
  console.log(`${right}/${total} known answers matched`);
  if (right !== total) process.exit(1);
}
