import { execFileSync } from "node:child_process";
import { getRemoteOriginUrl, parseGitHubRepo } from "../git.js";
import { extractKeywords, isBotAuthor, isTrivialBumpMessage, stripLockfiles } from "../noise-filter.js";
import type { GraveyardEntry } from "../types.js";

interface RawGitHubPR {
  number: number;
  title: string;
  body: string | null;
  closed_at: string | null;
  merged_at: string | null;
  html_url: string;
  user?: { login?: string; type?: string };
  labels?: Array<{ name?: string }>;
}

const STALE_LABEL_RE = /^(stale|duplicate|auto-?closed|inactive)$/i;

function tryFetchViaGhCli(owner: string, repo: string, limit: number): RawGitHubPR[] | null {
  try {
    const raw = execFileSync(
      "gh",
      [
        "api",
        `repos/${owner}/${repo}/pulls?state=closed&per_page=${Math.min(limit, 100)}&sort=updated&direction=desc`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 }
    );
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RawGitHubPR[]) : null;
  } catch {
    return null;
  }
}

async function tryFetchViaRestApi(
  owner: string,
  repo: string,
  limit: number,
  token: string
): Promise<RawGitHubPR[] | null> {
  try {
    const url = `https://api.github.com/repos/${owner}/${repo}/pulls?state=closed&per_page=${Math.min(limit, 100)}&sort=updated&direction=desc`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "graveyard-cli/0.1.0",
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    return Array.isArray(data) ? (data as RawGitHubPR[]) : null;
  } catch {
    return null;
  }
}

function tryFetchPrFiles(
  owner: string,
  repo: string,
  prNumber: number,
  useGh: boolean,
  token?: string
): string[] {
  if (useGh) {
    try {
      const raw = execFileSync(
        "gh",
        ["api", `repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 }
      );
      const parsed = JSON.parse(raw) as Array<{ filename?: string }>;
      if (Array.isArray(parsed)) {
        return parsed.map((f) => f.filename ?? "").filter(Boolean);
      }
    } catch {
      return [];
    }
  }
  void token;
  return [];
}

async function tryFetchPrFilesAsync(
  owner: string,
  repo: string,
  prNumber: number,
  token: string
): Promise<string[]> {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "User-Agent": "graveyard-cli/0.1.0",
        },
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{ filename?: string }>;
    return Array.isArray(data) ? data.map((f) => f.filename ?? "").filter(Boolean) : [];
  } catch {
    return [];
  }
}

export interface GitHubMinerResult {
  entries: GraveyardEntry[];
  warning?: string;
}

export async function mineClosedUnmergedPrs(
  cwd: string,
  opts?: { limit?: number }
): Promise<GitHubMinerResult> {
  const remoteUrl = getRemoteOriginUrl(cwd);
  const parsedRepo = parseGitHubRepo(remoteUrl);
  if (!parsedRepo) {
    return {
      entries: [],
      warning: "No GitHub remote found; skipping closed-unmerged PR mining.",
    };
  }

  const limit = opts?.limit ?? 50;
  const { owner, repo } = parsedRepo;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

  let usedGh = true;
  let rawPrs = tryFetchViaGhCli(owner, repo, limit);

  if (!rawPrs && token) {
    usedGh = false;
    rawPrs = await tryFetchViaRestApi(owner, repo, limit, token);
  }

  if (!rawPrs) {
    return {
      entries: [],
      warning:
        "GitHub PR mining skipped: authenticate with `gh auth login` or set GITHUB_TOKEN.",
    };
  }

  const entries: GraveyardEntry[] = [];

  for (const pr of rawPrs) {
    // Only closed-WITHOUT-merge PRs
    if (pr.merged_at) continue;

    const author = pr.user?.login ?? "unknown";
    if (pr.user?.type === "Bot" || isBotAuthor(author)) continue;
    if (isTrivialBumpMessage(pr.title)) continue;

    const labels = (pr.labels ?? []).map((l) => l.name ?? "").filter(Boolean);
    if (labels.some((label) => STALE_LABEL_RE.test(label))) continue;

    const rawFiles = usedGh
      ? tryFetchPrFiles(owner, repo, pr.number, true)
      : token
        ? await tryFetchPrFilesAsync(owner, repo, pr.number, token)
        : [];
    const files = stripLockfiles(rawFiles);

    const summaryBody = (pr.body ?? "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 320);

    const reason = summaryBody || `Closed without merge (PR #${pr.number}).`;
    const date = (pr.closed_at ?? "").slice(0, 10) || new Date().toISOString().slice(0, 10);
    const keywords = extractKeywords(`${pr.title} ${summaryBody} ${labels.join(" ")} ${files.join(" ")}`, 16);

    entries.push({
      id: `pr_${pr.number}`,
      kind: "closed_pr",
      title: pr.title,
      reason,
      date,
      author,
      files,
      packages: [],
      prNumber: pr.number,
      keywords,
      severity: files.length >= 2 ? "medium" : "low",
      url: pr.html_url,
      labels: labels.length > 0 ? labels : undefined,
    });
  }

  return { entries };
}
