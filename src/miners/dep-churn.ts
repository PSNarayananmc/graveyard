import {
  getFileContentAtCommit,
  getFileHistoryCommits,
  listManifestFilesInHistory,
} from "../git.js";
import { SUPPORTED_MANIFEST_BASENAMES, parseManifestDependencies } from "../manifests.js";
import { extractKeywords } from "../noise-filter.js";
import type { GitCommitMeta, GraveyardEntry } from "../types.js";

interface AddedDepRecord {
  commit: GitCommitMeta;
  timestampMs: number;
}

function sanitizeIdPart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
}

function daysBetween(startMs: number, endMs: number): number {
  const diff = Math.max(0, endMs - startMs);
  return Math.round(diff / (1000 * 60 * 60 * 24));
}

export function mineDepChurn(
  cwd: string,
  opts?: { since?: string; maxCommits?: number; githubRepoUrl?: string | null }
): GraveyardEntry[] {
  const manifestFiles = listManifestFilesInHistory(cwd, SUPPORTED_MANIFEST_BASENAMES, {
    since: opts?.since,
    maxCommits: opts?.maxCommits,
  });

  const entries: GraveyardEntry[] = [];

  for (const manifestPath of manifestFiles) {
    const commits = getFileHistoryCommits(cwd, manifestPath, {
      since: opts?.since,
      maxCommits: opts?.maxCommits,
    });

    if (commits.length === 0) continue;

    let prevDeps = new Set<string>();
    const activeAddedAt = new Map<string, AddedDepRecord>();

    for (const commit of commits) {
      const content = getFileContentAtCommit(cwd, commit.sha, manifestPath);
      if (content === null) {
        // File may have been deleted in this commit; skip to avoid flagging an entire repo cleanup.
        prevDeps = new Set();
        activeAddedAt.clear();
        continue;
      }

      const currDeps = parseManifestDependencies(manifestPath, content);
      const commitMs = Date.parse(commit.isoDate) || 0;

      // Track newly added packages (not present in previous snapshot).
      for (const pkg of currDeps) {
        if (!prevDeps.has(pkg)) {
          activeAddedAt.set(pkg, { commit, timestampMs: commitMs });
        }
      }

      // Detect removed packages (were present in previous snapshot AND absent now).
      // Version-only bumps keep the same package name in both sets, so they are NEVER flagged.
      for (const pkg of prevDeps) {
        if (!currDeps.has(pkg)) {
          const addedRecord = activeAddedAt.get(pkg);
          if (addedRecord) {
            const lifespanDays = daysBetween(addedRecord.timestampMs, commitMs);
            const reasonBody = commit.body
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l && !/^Signed-off-by:/i.test(l) && !/^Co-authored-by:/i.test(l))
              .join(" ");

            const reason = reasonBody
              ? `${commit.subject} — ${reasonBody}`
              : commit.subject;

            const title = `Removed dependency: ${pkg}`;
            const keywords = extractKeywords(
              `${pkg} ${manifestPath} ${commit.subject} ${reasonBody}`,
              14
            );

            const url = opts?.githubRepoUrl
              ? `${opts.githubRepoUrl}/commit/${commit.sha}`
              : undefined;

            entries.push({
              id: `dep_${sanitizeIdPart(pkg)}_${commit.shortSha}`,
              kind: "dep_removed",
              title,
              reason,
              originalCommit: addedRecord.commit.shortSha,
              revertCommit: commit.shortSha,
              date: commit.date,
              author: commit.author,
              files: [manifestPath],
              packages: [pkg],
              keywords,
              severity: "high",
              url,
              lifespanDays,
              manifest: manifestPath,
            });

            activeAddedAt.delete(pkg);
          }
        }
      }

      prevDeps = currDeps;
    }
  }

  return entries;
}
