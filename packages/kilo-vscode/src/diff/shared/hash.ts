import { createHash } from "node:crypto"
import type { DiffFile } from "../types"

export function hashFileDiffs(diffs: Omit<DiffFile, "before" | "after">[]): string {
  if (!diffs.length) return ""
  const hash = createHash("sha256")
  for (const diff of diffs) {
    const patch = diff.summarized ? "" : (diff.patch ?? "")
    hash.update(
      JSON.stringify([
        diff.file,
        diff.status,
        diff.additions,
        diff.deletions,
        !!diff.tracked,
        !!diff.generatedLike,
        !!diff.summarized,
        diff.stamp,
        patch.length,
      ]),
    )
    if (patch) hash.update(patch)
  }
  return hash.digest("hex")
}
