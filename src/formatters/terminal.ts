import pc from "picocolors";
import type { ConfidenceLevel, GraveyardIndex, MatchResult } from "../types.js";

function badge(confidence: ConfidenceLevel): string {
  switch (confidence) {
    case "high":
      return pc.bgRed(pc.white(pc.bold(" HIGH ")));
    case "medium":
      return pc.bgYellow(pc.black(pc.bold(" MEDIUM ")));
    case "low":
      return pc.bgBlue(pc.white(pc.bold(" LOW ")));
  }
}

export function formatScanSummary(
  version: string,
  index: GraveyardIndex,
  indexPath: string,
  elapsedMs: number,
  githubEnabled: boolean,
  warnings: string[]
): string {
  const secs = (elapsedMs / 1000).toFixed(1);
  const lines: string[] = [
    `${pc.bold(`graveyard v${version}`)} — scanned ${pc.cyan(index.commitCount.toLocaleString())} commits in ${pc.green(`${secs}s`)}`,
    `Found: ${pc.bold(String(index.stats.reverts))} reverted commits · ${pc.bold(String(index.stats.depRemovals))} removed packages · ${pc.bold(String(index.stats.closedPrs))} GitHub PRs${githubEnabled ? "" : pc.dim(" (pass --github to include)")}`,
  ];
  if (index.stats.filtered > 0) {
    lines.push(pc.dim(`Filtered out ${index.stats.filtered} noisy/re-applied entries`));
  }
  for (const w of warnings) {
    lines.push(pc.yellow(`⚠  ${w}`));
  }
  lines.push(pc.dim(`Saved ${indexPath}`));
  return lines.join("\n");
}

export function formatMatchCards(matches: MatchResult[], emptyMessage?: string): string {
  if (matches.length === 0) {
    return pc.green(emptyMessage ?? "No matching dead ends found in the graveyard.");
  }

  const cards: string[] = [];

  for (const match of matches) {
    const { entry } = match;
    const lines: string[] = [];
    const headerReason = match.reasons[0] ?? entry.title;

    if (entry.kind === "dep_removed") {
      const pkgLabel = entry.packages.join(", ");
      const lifespan =
        entry.lifespanDays !== undefined ? ` (after ${entry.lifespanDays} days)` : "";
      lines.push(`${pc.yellow("⚠")}  ${badge(match.confidence)} ${pc.bold(headerReason)}`);
      lines.push(
        `   Removed ${pc.cyan(entry.date)}${lifespan} — commit ${pc.dim(entry.revertCommit ?? "unknown")}: "${entry.reason}"`
      );
      if (pkgLabel && entry.manifest) {
        lines.push(`   ${pc.dim(`Manifest: ${entry.manifest}`)}`);
      }
    } else if (entry.kind === "revert") {
      const prSuffix = entry.prNumber ? ` (PR #${entry.prNumber})` : "";
      const fileLabel =
        match.matchedFiles.length > 0
          ? match.matchedFiles.join(", ")
          : entry.files.slice(0, 4).join(", ");
      lines.push(
        `${pc.yellow("⚠")}  ${badge(match.confidence)} ${pc.bold(`Revert overlap${fileLabel ? ` in ${fileLabel}` : ""}`)}`
      );
      lines.push(
        `   Reverted ${pc.cyan(entry.date)} — "${entry.title}"${prSuffix}`
      );
      if (entry.reason) {
        lines.push(`   ${pc.dim("Reason:")} ${entry.reason}`);
      }
    } else {
      const prSuffix = entry.prNumber ? ` (PR #${entry.prNumber})` : "";
      lines.push(
        `${pc.yellow("⚠")}  ${badge(match.confidence)} ${pc.bold(`Closed-unmerged PR${prSuffix}: ${entry.title}`)}`
      );
      lines.push(`   Closed ${pc.cyan(entry.date)} by ${entry.author}`);
      if (entry.reason) {
        lines.push(`   ${pc.dim("Reason:")} ${entry.reason}`);
      }
    }

    if (entry.url) {
      lines.push(`   ${pc.dim(entry.url)}`);
    }

    cards.push(lines.join("\n"));
  }

  return cards.join("\n\n");
}
