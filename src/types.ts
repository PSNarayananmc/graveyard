export type EntryKind = "revert" | "dep_removed" | "closed_pr";

export type ConfidenceLevel = "high" | "medium" | "low";

export interface GraveyardEntry {
  id: string;
  kind: EntryKind;
  title: string;
  reason: string;
  originalCommit?: string;
  revertCommit?: string;
  date: string;
  author: string;
  files: string[];
  packages: string[];
  prNumber?: number;
  keywords: string[];
  severity: ConfidenceLevel;
  url?: string;
  lifespanDays?: number;
  manifest?: string;
  labels?: string[];
  reapplied?: boolean;
  reappliedByCommit?: string;
}

export interface GraveyardStats {
  reverts: number;
  depRemovals: number;
  closedPrs: number;
  filtered: number;
}

export interface GraveyardIndex {
  version: "1";
  generatedAt: string;
  repoRoot: string;
  commitCount: number;
  stats: GraveyardStats;
  entries: GraveyardEntry[];
}

export interface MatchResult {
  entry: GraveyardEntry;
  confidence: ConfidenceLevel;
  score: number;
  reasons: string[];
  matchedFiles: string[];
  matchedPackages: string[];
  matchedKeywords: string[];
}

export interface DiffSummary {
  files: string[];
  addedPackages: string[];
  keywords: string[];
  diffText: string;
}

export interface ScanOptions {
  cwd?: string;
  since?: string;
  maxCommits?: number;
  github?: boolean;
  outPath?: string;
}

export interface CheckQuery {
  paths?: string[];
  packages?: string[];
  keywords?: string[];
  limit?: number;
  minConfidence?: ConfidenceLevel;
}

export interface DiffOptions {
  cwd?: string;
  ref?: string;
  staged?: boolean;
  minConfidence?: ConfidenceLevel;
  failOn?: ConfidenceLevel;
  verbose?: boolean;
}

export interface GitCommitMeta {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  author: string;
  date: string;
  isoDate: string;
  files: string[];
}
