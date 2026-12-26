import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { detectManifestKind, parseManifestDependencies } from "./manifests.js";
import { extractKeywords, stripLockfiles } from "./noise-filter.js";
import type { DiffSummary, GitCommitMeta } from "./types.js";

const MAX_BUFFER = 64 * 1024 * 1024;
const FIELD_SEP = "\x1f";
const RECORD_SEP = "\x1e";

export function runGit(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function tryRunGit(args: string[], cwd: string): string | null {
  try {
    return runGit(args, cwd);
  } catch {
    return null;
  }
}

export function getRepoRoot(cwd: string): string {
  const out = tryRunGit(["rev-parse", "--show-toplevel"], cwd);
  if (!out) {
    throw new Error(`Not inside a git repository: ${cwd}`);
  }
  return out.trim();
}

export function getCommitCount(
  cwd: string,
  opts?: { since?: string; maxCommits?: number }
): number {
  const args = ["rev-list", "--count", "HEAD"];
  if (opts?.since) args.push(`--since=${opts.since}`);
  if (opts?.maxCommits) args.push(`-n`, String(opts.maxCommits));
  const out = tryRunGit(args, cwd);
  return out ? Number.parseInt(out.trim(), 10) || 0 : 0;
}

export function parseGitLogRecords(output: string): GitCommitMeta[] {
  const commits: GitCommitMeta[] = [];
  if (!output.trim()) return commits;

  const records = output.split(RECORD_SEP);
  for (const record of records) {
    const trimmed = record.trim();
    if (!trimmed) continue;

    // Header and optional file list are separated by first blank line after FIELD_SEP fields
    const fields = trimmed.split(FIELD_SEP);
    if (fields.length < 5) continue;

    const sha = (fields[0] ?? "").trim();
    const author = (fields[1] ?? "").trim();
    const isoDate = (fields[2] ?? "").trim();
    const subject = (fields[3] ?? "").trim();
    const bodyAndFiles = fields.slice(4).join(FIELD_SEP);

    // We append a sentinel marker before the --name-only output.
    const fileMarker = "\x1d";
    let body = bodyAndFiles;
    let files: string[] = [];
    const markerIdx = bodyAndFiles.indexOf(fileMarker);
    if (markerIdx >= 0) {
      body = bodyAndFiles.slice(0, markerIdx).trim();
      files = bodyAndFiles
        .slice(markerIdx + 1)
        .split(/\r?\n/)
        .map((f) => f.trim())
        .filter(Boolean);
    } else {
      body = bodyAndFiles.trim();
    }

    if (!sha) continue;
    commits.push({
      sha,
      shortSha: sha.slice(0, 7),
      author,
      isoDate,
      date: isoDate.slice(0, 10),
      subject,
      body,
      files: [...new Set(files)],
    });
  }

  return commits;
}

export function getGitLog(
  cwd: string,
  extraArgs: string[] = []
): GitCommitMeta[] {
  const format = `${RECORD_SEP}%H${FIELD_SEP}%an${FIELD_SEP}%aI${FIELD_SEP}%s${FIELD_SEP}%b\x1d`;
  const args = ["log", `--format=${format}`, "--name-only", ...extraArgs];
  const out = tryRunGit(args, cwd);
  if (!out) return [];
  return parseGitLogRecords(out);
}

export function getCommitDetails(cwd: string, sha: string): GitCommitMeta | null {
  const format = `%H${FIELD_SEP}%an${FIELD_SEP}%aI${FIELD_SEP}%s${FIELD_SEP}%b\x1d`;
  const out = tryRunGit(
    ["show", "--no-color", "--pretty=format:" + format, "--name-only", sha],
    cwd
  );
  if (!out) return null;
  const parsed = parseGitLogRecords(`${RECORD_SEP}${out}`);
  return parsed[0] ?? null;
}

export function getFileHistoryCommits(
  cwd: string,
  filePath: string,
  opts?: { since?: string; maxCommits?: number }
): GitCommitMeta[] {
  const format = `${RECORD_SEP}%H${FIELD_SEP}%an${FIELD_SEP}%aI${FIELD_SEP}%s${FIELD_SEP}%b\x1d`;
  const args = ["log", "--reverse", `--format=${format}`];
  if (opts?.since) args.push(`--since=${opts.since}`);
  if (opts?.maxCommits) args.push(`-n`, String(opts.maxCommits));
  args.push("--", filePath);
  const out = tryRunGit(args, cwd);
  if (!out) return [];
  return parseGitLogRecords(out);
}

export function getFileContentAtCommit(
  cwd: string,
  sha: string,
  filePath: string
): string | null {
  return tryRunGit(["show", `${sha}:${filePath}`], cwd);
}

export function listManifestFilesInHistory(
  cwd: string,
  manifestNames: string[],
  opts?: { since?: string; maxCommits?: number }
): string[] {
  const args = ["log", "--name-only", "--pretty=format:"];
  if (opts?.since) args.push(`--since=${opts.since}`);
  if (opts?.maxCommits) args.push(`-n`, String(opts.maxCommits));
  args.push("--");
  for (const name of manifestNames) {
    args.push(`:(glob)**/${name}`);
    args.push(name);
  }
  const out = tryRunGit(args, cwd);
  if (!out) return [];
  const files = new Set<string>();
  for (const line of out.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && detectManifestKind(trimmed)) {
      files.add(trimmed);
    }
  }
  return [...files].sort();
}

export function getRemoteOriginUrl(cwd: string): string | null {
  const out = tryRunGit(["config", "--get", "remote.origin.url"], cwd);
  return out ? out.trim() : null;
}

export function parseGitHubRepo(remoteUrl: string | null): { owner: string; repo: string } | null {
  if (!remoteUrl) return null;
  // Supports https://github.com/owner/repo(.git) and git@github.com:owner/repo(.git)
  const httpsMatch = /github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(remoteUrl.trim());
  if (httpsMatch?.[1] && httpsMatch[2]) {
    return { owner: httpsMatch[1], repo: httpsMatch[2] };
  }
  const sshMatch = /github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(remoteUrl.trim());
  if (sshMatch?.[1] && sshMatch[2]) {
    return { owner: sshMatch[1], repo: sshMatch[2] };
  }
  return null;
}

export function getDiff(
  cwd: string,
  opts: { ref?: string; staged?: boolean } = {}
): DiffSummary {
  const diffArgs = ["diff", "--no-color"];
  if (opts.staged) {
    diffArgs.push("--cached");
  }
  if (opts.ref) {
    diffArgs.push(opts.ref);
  }

  const nameOnlyArgs = [...diffArgs, "--name-only"];
  const filesOut = tryRunGit(nameOnlyArgs, cwd) ?? "";
  const allFiles = [
    ...new Set(
      filesOut
        .split(/\r?\n/)
        .map((f) => f.trim())
        .filter(Boolean)
    ),
  ];

  const diffText = tryRunGit([...diffArgs, "-U0"], cwd) ?? "";
  const addedPackages = new Set<string>();

  const beforeRef = opts.ref ?? "HEAD";

  for (const file of allFiles) {
    if (!detectManifestKind(file)) continue;

    const beforeContent = tryRunGit(["show", `${beforeRef}:${file}`], cwd) ?? "";
    let afterContent: string | null = null;

    if (opts.staged) {
      afterContent = tryRunGit(["show", `:${file}`], cwd);
    } else {
      const absPath = path.join(cwd, file);
      if (fs.existsSync(absPath)) {
        try {
          afterContent = fs.readFileSync(absPath, "utf8");
        } catch {
          afterContent = null;
        }
      }
    }

    if (afterContent === null) continue;

    const beforeDeps = parseManifestDependencies(file, beforeContent);
    const afterDeps = parseManifestDependencies(file, afterContent);

    for (const dep of afterDeps) {
      if (!beforeDeps.has(dep)) {
        addedPackages.add(dep);
      }
    }
  }

  // Extract keywords from added lines in the diff (excluding file headers)
  const addedLines = diffText
    .split(/\r?\n/)
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join(" ");

  const cleanFiles = stripLockfiles(allFiles);
  const keywords = extractKeywords(`${cleanFiles.join(" ")} ${addedLines}`, 24);

  return {
    files: cleanFiles,
    addedPackages: [...addedPackages].sort(),
    keywords,
    diffText,
  };
}
