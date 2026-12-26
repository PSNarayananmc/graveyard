import { getCommitDetails, getGitLog } from "../git.js";
import { extractKeywords, stripLockfiles } from "../noise-filter.js";
import type { GitCommitMeta, GraveyardEntry } from "../types.js";

const REVERT_SUBJECT_RE = /^Revert\s+"(.+)"\s*$/i;
const REVERT_SUBJECT_ALT_RE = /^Revert\s+(.+)$/i;
const REVERTS_COMMIT_RE = /This reverts commit\s+([0-9a-f]{7,40})\b/i;
const PR_NUMBER_RE = /(?:\(#(\d+)\)|\bPR\s*#(\d+)\b|\bpull\s+#(\d+)\b)/i;

interface ParsedRevert {
  commit: GitCommitMeta;
  revertedSha: string | null;
  revertedTitle: string;
  isReapplyText: boolean;
}

function parseRevertCommit(commit: GitCommitMeta): ParsedRevert | null {
  const isRevertSubject =
    REVERT_SUBJECT_RE.test(commit.subject) ||
    /^Revert\s+/i.test(commit.subject) ||
    REVERTS_COMMIT_RE.test(commit.body);

  if (!isRevertSubject) return null;

  const shaMatch = REVERTS_COMMIT_RE.exec(commit.body);
  const revertedSha = shaMatch?.[1] ?? null;

  const quotedMatch = REVERT_SUBJECT_RE.exec(commit.subject);
  const altMatch = REVERT_SUBJECT_ALT_RE.exec(commit.subject);
  const revertedTitle = (quotedMatch?.[1] ?? altMatch?.[1] ?? commit.subject).trim();

  const isReapplyText =
    /^Revert\s+"Revert\s+/i.test(commit.subject) ||
    /^Reapply\s+/i.test(commit.subject);

  return {
    commit,
    revertedSha,
    revertedTitle,
    isReapplyText,
  };
}

function extractReasonFromRevertBody(body: string): string {
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (/^This reverts commit\s+[0-9a-f]{7,40}\.?$/i.test(l)) return false;
      if (/^Signed-off-by:/i.test(l)) return false;
      if (/^Co-authored-by:/i.test(l)) return false;
      if (/^Change-Id:/i.test(l)) return false;
      return true;
    });

  return lines.join(" ").trim();
}

function extractPrNumber(text: string): number | undefined {
  const match = PR_NUMBER_RE.exec(text);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!raw) return undefined;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num : undefined;
}

export function mineGitReverts(
  cwd: string,
  opts?: { since?: string; maxCommits?: number; githubRepoUrl?: string | null }
): GraveyardEntry[] {
  const logArgs: string[] = [];
  if (opts?.since) logArgs.push(`--since=${opts.since}`);
  if (opts?.maxCommits) logArgs.push(`-n`, String(opts.maxCommits));

  const commits = getGitLog(cwd, logArgs);
  const commitBySha = new Map<string, GitCommitMeta>();
  for (const c of commits) {
    commitBySha.set(c.sha, c);
  }

  const parsedReverts: ParsedRevert[] = [];
  for (const commit of commits) {
    const parsed = parseRevertCommit(commit);
    if (parsed) parsedReverts.push(parsed);
  }

  // Track which revert commits were themselves reverted (revert-of-a-revert -> re-applied).
  const reappliedRevertShas = new Map<string, string>(); // revertedRevertSha -> reapplyingCommitSha

  const resolveCommit = (shaPrefix: string | null): GitCommitMeta | null => {
    if (!shaPrefix) return null;
    const exact = commitBySha.get(shaPrefix);
    if (exact) return exact;
    for (const [fullSha, meta] of commitBySha) {
      if (fullSha.startsWith(shaPrefix)) return meta;
    }
    return getCommitDetails(cwd, shaPrefix);
  };

  for (const r of parsedReverts) {
    if (!r.revertedSha) continue;
    const target = resolveCommit(r.revertedSha);
    if (!target) continue;

    // If the target of this revert is itself a revert commit, mark that earlier revert as re-applied!
    const targetAsRevert = parseRevertCommit(target);
    if (targetAsRevert || r.isReapplyText) {
      reappliedRevertShas.set(target.sha, r.commit.shortSha);
    }
  }

  const entries: GraveyardEntry[] = [];

  for (const r of parsedReverts) {
    // Do not emit the "re-apply" revert itself as a dead end — it restored the original feature!
    if (r.isReapplyText) {
      continue;
    }

    const original = resolveCommit(r.revertedSha);
    const reappliedBy = reappliedRevertShas.get(r.commit.sha);

    const files = stripLockfiles(
      original && original.files.length > 0 ? original.files : r.commit.files
    );

    const title = original?.subject || r.revertedTitle;
    const reasonText = extractReasonFromRevertBody(r.commit.body);
    const reason =
      reasonText ||
      (original
        ? `Reverted commit ${original.shortSha} ("${original.subject}")`
        : "Reverted without an explicit reason in the commit message.");

    const prNumber =
      extractPrNumber(`${r.commit.subject}\n${r.commit.body}`) ??
      (original ? extractPrNumber(`${original.subject}\n${original.body}`) : undefined);

    const keywordSource = `${title} ${reasonText} ${original?.body ?? ""} ${files.join(" ")}`;
    const keywords = extractKeywords(keywordSource, 16);

    const severity = reasonText && files.length >= 2 ? "high" : files.length >= 1 ? "medium" : "low";

    const url =
      opts?.githubRepoUrl && prNumber
        ? `${opts.githubRepoUrl}/pull/${prNumber}`
        : opts?.githubRepoUrl
          ? `${opts.githubRepoUrl}/commit/${r.commit.sha}`
          : undefined;

    entries.push({
      id: `rev_${r.commit.shortSha}`,
      kind: "revert",
      title,
      reason,
      originalCommit: original?.shortSha ?? (r.revertedSha ? r.revertedSha.slice(0, 7) : undefined),
      revertCommit: r.commit.shortSha,
      date: r.commit.date,
      author: original?.author ?? r.commit.author,
      files,
      packages: [],
      prNumber,
      keywords,
      severity,
      url,
      reapplied: Boolean(reappliedBy),
      reappliedByCommit: reappliedBy,
    });
  }

  return entries;
}
