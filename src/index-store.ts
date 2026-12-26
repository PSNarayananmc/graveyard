import fs from "node:fs";
import path from "node:path";
import { extractKeywords } from "./noise-filter.js";
import type {
  CheckQuery,
  ConfidenceLevel,
  GraveyardEntry,
  GraveyardIndex,
  MatchResult,
} from "./types.js";

export const DEFAULT_INDEX_REL_PATH = path.join(".graveyard", "index.json");

export function resolveIndexPath(cwd: string, outPath?: string): string {
  if (outPath) {
    return path.isAbsolute(outPath) ? outPath : path.resolve(cwd, outPath);
  }
  return path.resolve(cwd, DEFAULT_INDEX_REL_PATH);
}

export function saveIndex(indexPath: string, index: GraveyardIndex): void {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + "\n", "utf8");
}

export function loadIndex(indexPath: string): GraveyardIndex {
  if (!fs.existsSync(indexPath)) {
    throw new Error(
      `No graveyard index found at ${indexPath}. Run \`graveyard scan\` first.`
    );
  }
  const raw = fs.readFileSync(indexPath, "utf8");
  return JSON.parse(raw) as GraveyardIndex;
}

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export function meetsMinConfidence(
  level: ConfidenceLevel,
  minLevel: ConfidenceLevel
): boolean {
  return CONFIDENCE_RANK[level] >= CONFIDENCE_RANK[minLevel];
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
}

export function pathsOverlap(queryPath: string, entryPath: string): boolean {
  const q = normalizePath(queryPath);
  const e = normalizePath(entryPath);
  if (!q || !e) return false;
  if (q === e) return true;
  if (e.startsWith(`${q}/`)) return true;
  if (q.startsWith(`${e}/`)) return true;
  return false;
}

function entryToTerms(entry: GraveyardEntry): string[] {
  const raw = [
    entry.title,
    entry.reason,
    entry.packages.join(" "),
    entry.files.join(" "),
    entry.keywords.join(" "),
  ].join(" ");
  return raw
    .toLowerCase()
    .replace(/[`'"(){}[\],;:!?<>\\/|]+/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((t) => t.length >= 2);
}

/**
 * Lightweight pure-TS BM25 scorer (k1 = 1.5, b = 0.75) over index entries.
 */
export function computeBm25Scores(
  entries: GraveyardEntry[],
  queryTerms: string[]
): number[] {
  const N = entries.length;
  if (N === 0 || queryTerms.length === 0) return entries.map(() => 0);

  const uniqueQueryTerms = [...new Set(queryTerms.map((t) => t.toLowerCase()))];
  const docs = entries.map((e) => {
    const terms = entryToTerms(e);
    const freq = new Map<string, number>();
    for (const term of terms) {
      freq.set(term, (freq.get(term) ?? 0) + 1);
    }
    return { length: terms.length, freq };
  });

  const avgdl = docs.reduce((acc, d) => acc + d.length, 0) / N || 1;
  const k1 = 1.5;
  const b = 0.75;

  const idf = new Map<string, number>();
  for (const qt of uniqueQueryTerms) {
    let df = 0;
    for (const d of docs) {
      if ((d.freq.get(qt) ?? 0) > 0) df++;
    }
    idf.set(qt, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  }

  return docs.map((d) => {
    let score = 0;
    for (const qt of uniqueQueryTerms) {
      const tf = d.freq.get(qt) ?? 0;
      if (tf === 0) continue;
      const termIdf = idf.get(qt) ?? 0;
      const denom = tf + k1 * (1 - b + (b * d.length) / avgdl);
      score += termIdf * ((tf * (k1 + 1)) / denom);
    }
    return score;
  });
}

function normalizePkgName(pkg: string): string {
  return pkg.trim().toLowerCase();
}

export function searchIndex(
  index: GraveyardIndex,
  query: CheckQuery
): MatchResult[] {
  const paths = (query.paths ?? []).filter(Boolean);
  const packages = (query.packages ?? []).map(normalizePkgName).filter(Boolean);
  const keywords = (query.keywords ?? []).flatMap((k) => extractKeywords(k, 16));
  const rawLowerKeywords = (query.keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);
  const allQueryTerms = [...new Set([...keywords, ...rawLowerKeywords, ...packages])];

  const bm25Scores = computeBm25Scores(index.entries, allQueryTerms);
  const results: MatchResult[] = [];

  for (let i = 0; i < index.entries.length; i++) {
    const entry = index.entries[i]!;
    const matchedFiles = entry.files.filter((ef) =>
      paths.some((qp) => pathsOverlap(qp, ef))
    );
    const matchedPackages = entry.packages.filter((ep) =>
      packages.includes(normalizePkgName(ep))
    );
    // Also match when user passes a single package name as a keyword in `graveyard check moment`
    const pkgKeywordMatches =
      matchedPackages.length === 0
        ? entry.packages.filter((ep) => rawLowerKeywords.includes(normalizePkgName(ep)))
        : [];
    const allMatchedPkgs = [...new Set([...matchedPackages, ...pkgKeywordMatches])];

    const bm25 = bm25Scores[i] ?? 0;
    const entryKeywordsLower = new Set(entry.keywords.map((k) => k.toLowerCase()));
    const matchedKeywords = allQueryTerms.filter(
      (qt) =>
        entryKeywordsLower.has(qt) ||
        entry.title.toLowerCase().includes(qt) ||
        entry.reason.toLowerCase().includes(qt)
    );

    if (
      matchedFiles.length === 0 &&
      allMatchedPkgs.length === 0 &&
      bm25 <= 0.01 &&
      matchedKeywords.length === 0
    ) {
      continue;
    }

    const reasons: string[] = [];
    let confidence: ConfidenceLevel = "low";

    if (allMatchedPkgs.length > 0 && entry.kind === "dep_removed") {
      confidence = "high";
      reasons.push(`Exact removed package match: ${allMatchedPkgs.join(", ")}`);
    } else if (
      entry.kind === "revert" &&
      matchedFiles.length >= 2 &&
      Boolean(entry.reason && entry.reason.trim().length > 0)
    ) {
      confidence = "high";
      reasons.push(
        `Multiple files (${matchedFiles.length}) overlap revert commit with recorded reason`
      );
    } else if (
      matchedFiles.length >= 1 &&
      (entry.kind === "revert" || entry.kind === "closed_pr" || entry.kind === "dep_removed")
    ) {
      confidence = "medium";
      reasons.push(`File overlap (${matchedFiles.join(", ")})`);
    } else {
      confidence = "low";
      reasons.push(`Keyword match: ${matchedKeywords.slice(0, 5).join(", ")}`);
    }

    const score =
      allMatchedPkgs.length * 100 +
      matchedFiles.length * 15 +
      bm25 * 3 +
      matchedKeywords.length * 0.5;

    if (query.minConfidence && !meetsMinConfidence(confidence, query.minConfidence)) {
      continue;
    }

    results.push({
      entry,
      confidence,
      score: Number(score.toFixed(3)),
      reasons,
      matchedFiles,
      matchedPackages: allMatchedPkgs,
      matchedKeywords: [...new Set(matchedKeywords)].slice(0, 8),
    });
  }

  results.sort(
    (a, b) =>
      CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
      b.score - a.score ||
      b.entry.date.localeCompare(a.entry.date)
  );

  const limit = query.limit ?? 10;
  return results.slice(0, limit);
}
