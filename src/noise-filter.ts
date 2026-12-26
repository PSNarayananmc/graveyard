import type { GraveyardEntry } from "./types.js";

const BOT_AUTHOR_PATTERNS = [
  /\bdependabot\b/i,
  /\brenovate\b/i,
  /\bsnyk[- ]?bot\b/i,
  /\bgithub-actions\b/i,
  /\bcodecov\b/i,
  /\bgreenkeeper\b/i,
  /\bdepfu\b/i,
  /\bmergify\b/i,
  /\[bot\]$/i,
];

const TRIVIAL_BUMP_PATTERNS = [
  /^chore(\([^)]*\))?:\s*(bump|update)\s+/i,
  /^build\(deps(-dev)?\):\s*bump\s+/i,
  /^bump\s+\S+\s+from\s+\S+\s+to\s+/i,
  /^update\s+(lockfile|package-lock|yarn\.lock|pnpm-lock)/i,
  /^revert\s+["']?chore(\([^)]*\))?:\s*bump\s+/i,
  /^revert\s+["']?build\(deps(-dev)?\):\s*bump\s+/i,
];

const LOCKFILE_BASENAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "cargo.lock",
  "go.sum",
  "poetry.lock",
  "uv.lock",
  "pipfile.lock",
  "gemfile.lock",
  "composer.lock",
]);

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "by", "can",
  "commit", "did", "do", "does", "for", "from", "had", "has", "have", "in",
  "into", "is", "it", "its", "of", "on", "or", "pr", "pull", "request",
  "revert", "reverted", "reverts", "should", "so", "that", "the", "their",
  "then", "there", "these", "this", "those", "to", "use", "using", "was",
  "were", "when", "which", "with", "without", "would", "not", "no", "but",
  "because", "after", "before", "due", "via", "into", "over", "under",
  "chore", "feat", "fix", "refactor", "test", "docs", "ci", "build", "perf",
  "add", "added", "adding", "remove", "removed", "removing", "update",
  "updated", "merge", "branch", "main", "master",
]);

export function isBotAuthor(author: string): boolean {
  const trimmed = author.trim();
  return BOT_AUTHOR_PATTERNS.some((re) => re.test(trimmed));
}

export function isTrivialBumpMessage(message: string): boolean {
  const trimmed = message.trim();
  return TRIVIAL_BUMP_PATTERNS.some((re) => re.test(trimmed));
}

export function isLockfilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  return LOCKFILE_BASENAMES.has(base);
}

export function stripLockfiles(files: string[]): string[] {
  return files.filter((f) => !isLockfilePath(f));
}

export function isLockfileOnly(files: string[]): boolean {
  return files.length > 0 && files.every((f) => isLockfilePath(f));
}

export function extractKeywords(text: string, maxKeywords = 16): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[`'"(){}[\],;:!?<>\\/|]+/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((t) => t.length >= 3 && t.length <= 40 && !/^\d+$/.test(t) && !STOP_WORDS.has(t));

  const counts = new Map<string, number>();
  for (const token of tokens) {
    // Also skip pure git SHAs
    if (/^[0-9a-f]{7,40}$/.test(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxKeywords)
    .map(([token]) => token);
}

export function filterEntries(rawEntries: GraveyardEntry[]): {
  entries: GraveyardEntry[];
  filteredCount: number;
} {
  const kept: GraveyardEntry[] = [];
  const seenIds = new Set<string>();
  let filteredCount = 0;

  for (const entry of rawEntries) {
    if (seenIds.has(entry.id)) {
      filteredCount++;
      continue;
    }

    // Drop revert-of-a-revert entries that were later re-applied.
    if (entry.reapplied) {
      filteredCount++;
      continue;
    }

    // Drop bot-authored dependency/PR noise.
    if (isBotAuthor(entry.author)) {
      filteredCount++;
      continue;
    }

    // Drop trivial version-bump commits (for reverts and PRs).
    if (entry.kind !== "dep_removed" && isTrivialBumpMessage(entry.title)) {
      filteredCount++;
      continue;
    }

    // Drop lockfile-only reverts.
    if (entry.kind === "revert" && isLockfileOnly(entry.files)) {
      filteredCount++;
      continue;
    }

    const cleanedFiles = stripLockfiles(entry.files);
    seenIds.add(entry.id);
    kept.push({
      ...entry,
      files: cleanedFiles,
    });
  }

  return { entries: kept, filteredCount };
}
