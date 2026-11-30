import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** evals/major-review */
export const EVAL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = execFileSync("git", ["-C", EVAL_DIR, "rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
export const TRACING_PLUGIN = join(EVAL_DIR, "tracing-plugin");
export const GH_SHIM_DIR = join(EVAL_DIR, "bin");
export const RESULTS_DIR = join(EVAL_DIR, "results");
