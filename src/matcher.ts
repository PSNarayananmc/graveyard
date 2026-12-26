import { meetsMinConfidence, searchIndex } from "./index-store.js";
import type {
  ConfidenceLevel,
  DiffSummary,
  GraveyardIndex,
  MatchResult,
} from "./types.js";

/**
 * Matches a git diff summary (changed files, newly added deps, diff keywords)
 * against the graveyard index using the report's confidence rules:
 *  - High: newly added dependency exactly matches a removed package,
 *          OR >= 2 touched files overlap a revert commit with an explicit reason.
 *  - Medium: single touched file overlaps a revert commit or closed-unmerged PR.
 *  - Low: keyword-only match (included only when minConfidence is "low" / verbose).
 */
export function matchDiffAgainstIndex(
  index: GraveyardIndex,
  diff: DiffSummary,
  opts?: { minConfidence?: ConfidenceLevel; limit?: number }
): MatchResult[] {
  const minConfidence = opts?.minConfidence ?? "medium";
  const limit = opts?.limit ?? 20;

  if (
    diff.files.length === 0 &&
    diff.addedPackages.length === 0 &&
    diff.keywords.length === 0
  ) {
    return [];
  }

  const rawResults = searchIndex(index, {
    paths: diff.files,
    packages: diff.addedPackages,
    keywords: diff.keywords,
    limit: index.entries.length || 1,
    minConfidence: "low",
  });

  // Refine confidence strictly for diff matching:
  // A package that was merely present in the manifest (not newly added) shouldn't fire HIGH.
  const addedPkgSet = new Set(diff.addedPackages.map((p) => p.toLowerCase()));

  const refined: MatchResult[] = [];
  for (const r of rawResults) {
    const newlyReintroduced = r.entry.packages.filter((p) =>
      addedPkgSet.has(p.toLowerCase())
    );

    let confidence: ConfidenceLevel = "low";
    const reasons: string[] = [];

    if (r.entry.kind === "dep_removed" && newlyReintroduced.length > 0) {
      confidence = "high";
      reasons.push(
        `Removed dependency re-introduced: \`${newlyReintroduced.join("`, `")}\``
      );
    } else if (
      r.entry.kind === "revert" &&
      r.matchedFiles.length >= 2 &&
      hasExplicitReason(r.entry.reason)
    ) {
      confidence = "high";
      reasons.push(
        `Revert overlap in ${r.matchedFiles.length} files: ${r.matchedFiles.join(", ")}`
      );
    } else if (
      r.matchedFiles.length >= 1 &&
      (r.entry.kind === "revert" || r.entry.kind === "closed_pr")
    ) {
      confidence = "medium";
      reasons.push(`File overlap in ${r.matchedFiles.join(", ")}`);
    } else if (r.entry.kind === "dep_removed" && r.matchedFiles.length >= 1) {
      // Editing package.json without re-adding a removed dep is only low confidence noise.
      confidence = "low";
      reasons.push(`Touched manifest ${r.matchedFiles.join(", ")} (package not re-added)`);
    } else if (r.matchedKeywords.length > 0) {
      confidence = "low";
      reasons.push(`Keyword match: ${r.matchedKeywords.slice(0, 5).join(", ")}`);
    } else {
      continue;
    }

    if (!meetsMinConfidence(confidence, minConfidence)) {
      continue;
    }

    refined.push({
      ...r,
      confidence,
      reasons,
      matchedPackages: newlyReintroduced,
    });
  }

  return refined.slice(0, limit);
}

function hasExplicitReason(reason: string): boolean {
  const trimmed = reason.trim();
  if (!trimmed) return false;
  if (/^Reverted without an explicit reason/i.test(trimmed)) return false;
  return true;
}

export function shouldFailOnConfidence(
  matches: MatchResult[],
  failOn?: ConfidenceLevel
): boolean {
  if (!failOn) return false;
  return matches.some((m) => meetsMinConfidence(m.confidence, failOn));
}
