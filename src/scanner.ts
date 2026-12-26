import { getCommitCount, getRemoteOriginUrl, getRepoRoot, parseGitHubRepo } from "./git.js";
import { resolveIndexPath, saveIndex } from "./index-store.js";
import { mineDepChurn } from "./miners/dep-churn.js";
import { mineGitReverts } from "./miners/git-reverts.js";
import { mineClosedUnmergedPrs } from "./miners/github-prs.js";
import { filterEntries } from "./noise-filter.js";
import type { GraveyardIndex, ScanOptions } from "./types.js";

export interface ScanResult {
  index: GraveyardIndex;
  indexPath: string;
  elapsedMs: number;
  warnings: string[];
}

export async function runScan(opts: ScanOptions = {}): Promise<ScanResult> {
  const start = performance.now();
  const cwd = opts.cwd ?? process.cwd();
  const repoRoot = getRepoRoot(cwd);
  const maxCommits = opts.maxCommits ?? 5000;
  const warnings: string[] = [];

  const remoteUrl = getRemoteOriginUrl(repoRoot);
  const ghRepo = parseGitHubRepo(remoteUrl);
  const githubRepoUrl = ghRepo ? `https://github.com/${ghRepo.owner}/${ghRepo.repo}` : null;

  const commitCount = getCommitCount(repoRoot, {
    since: opts.since,
    maxCommits,
  });

  const revertEntries = mineGitReverts(repoRoot, {
    since: opts.since,
    maxCommits,
    githubRepoUrl,
  });

  const depEntries = mineDepChurn(repoRoot, {
    since: opts.since,
    maxCommits,
    githubRepoUrl,
  });

  let prEntries: typeof revertEntries = [];
  if (opts.github) {
    const ghResult = await mineClosedUnmergedPrs(repoRoot, { limit: 100 });
    prEntries = ghResult.entries;
    if (ghResult.warning) warnings.push(ghResult.warning);
  }

  const combined = [...revertEntries, ...depEntries, ...prEntries];
  const { entries, filteredCount } = filterEntries(combined);

  // Sort newest first
  entries.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

  const index: GraveyardIndex = {
    version: "1",
    generatedAt: new Date().toISOString(),
    repoRoot,
    commitCount,
    stats: {
      reverts: entries.filter((e) => e.kind === "revert").length,
      depRemovals: entries.filter((e) => e.kind === "dep_removed").length,
      closedPrs: entries.filter((e) => e.kind === "closed_pr").length,
      filtered: filteredCount,
    },
    entries,
  };

  const indexPath = resolveIndexPath(repoRoot, opts.outPath);
  saveIndex(indexPath, index);

  const elapsedMs = Math.round(performance.now() - start);
  return { index, indexPath, elapsedMs, warnings };
}
