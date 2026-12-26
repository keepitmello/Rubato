/**
 * Guards routine VCS status polling against `git diff-index -M --numstat` inflating thousands of
 * blobs from multi-GB packfiles when a repo has huge dirty or deleted file counts.
 *
 * Benchmark on a repo with 5,780 deleted files in multi-GB packfiles:
 * - `git diff-index -M --numstat -z HEAD --`: 2.39s, 1,097 MB max RSS
 * - `git diff-index --raw -z HEAD --`:        0.03s, 10.1 MB max RSS
 *
 * Because `git status --porcelain=2 -z` already lists every tracked change record (`1 `, `2 `,
 * `u `) and `statusDetails` populates `changedFilesWithoutNumstat` from it, skipping `--numstat`
 * above the threshold avoids inflating blobs while keeping all changed paths intact.
 */
export const RUBATO_NUMSTAT_MAX_TRACKED_CHANGES = 500;

/**
 * Counts tracked change records (`1 `, `2 `, `u `) in `git status --porcelain=2 -z` output.
 * Skips the original-path record immediately following each `2 ` rename/copy record so filenames
 * starting with `"1 "`, `"2 "`, or `"u "` are never double-counted.
 */
export function countPorcelainV2TrackedChanges(stdout: string): number {
  const records = stdout.split("\0");
  let count = 0;
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    if (record.startsWith("1 ") || record.startsWith("u ")) {
      count++;
    } else if (record.startsWith("2 ")) {
      count++;
      index++;
    }
  }
  return count;
}

/** True when tracked change volume is too large to run `git diff-index --numstat` safely. */
export function shouldSkipDiffIndexNumstat(trackedChanges: number): boolean {
  return trackedChanges > RUBATO_NUMSTAT_MAX_TRACKED_CHANGES;
}
