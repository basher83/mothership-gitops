import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** major-review/ */
export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = execFileSync("git", ["-C", PACKAGE_DIR, "rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
/** The repository and commit an eval run is built from, recorded on its Phoenix session annotation. */
export const REPO = "basher83/mothership-gitops";
export const HEAD_COMMIT = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
export const RUBRIC = join(REPO_ROOT, ".github/major-review.md");
export const TRACING_PLUGIN = join(PACKAGE_DIR, "tracing-plugin");
export const RESULTS_DIR = join(PACKAGE_DIR, "results");
