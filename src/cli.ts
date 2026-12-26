#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import pc from "picocolors";
import { formatMarkdownReport, selectTopEntries } from "./formatters/report-md.js";
import { formatMatchCards, formatScanSummary } from "./formatters/terminal.js";
import { getDiff, getRepoRoot } from "./git.js";
import { loadIndex, resolveIndexPath, searchIndex } from "./index-store.js";
import { matchDiffAgainstIndex, shouldFailOnConfidence } from "./matcher.js";
import { startMcpServer } from "./mcp.js";
import { runScan } from "./scanner.js";
import type { ConfidenceLevel } from "./types.js";

const VERSION = "0.1.0";

function parseConfidence(value: string, flagName: string): ConfidenceLevel {
  const lower = value.toLowerCase();
  if (lower === "high" || lower === "medium" || lower === "low") {
    return lower;
  }
  throw new Error(`Invalid value "${value}" for ${flagName}. Expected high, medium, or low.`);
}

function getEffectiveRoot(cwd: string): string {
  try {
    return getRepoRoot(cwd);
  } catch {
    return cwd;
  }
}

const program = new Command();

program
  .name("graveyard")
  .description(
    "Automatically indexes reverted commits, abandoned packages, and closed-unmerged PRs so engineers and AI agents stop repeating dead ends."
  )
  .version(VERSION);

program
  .command("scan")
  .description("Scan git history and build/update .graveyard/index.json")
  .option("--since <date|ref>", "Limit git history window (e.g., \"2 years ago\")")
  .option("--max-commits <n>", "Maximum commits to scan", "5000")
  .option("--github", "Also mine closed-unmerged PRs (uses gh CLI or GITHUB_TOKEN)", false)
  .option("--out <path>", "Output path for index JSON (default: .graveyard/index.json)")
  .action(async (opts: { since?: string; maxCommits: string; github: boolean; out?: string }) => {
    const maxCommits = Number.parseInt(opts.maxCommits, 10);
    if (!Number.isFinite(maxCommits) || maxCommits <= 0) {
      console.error(pc.red(`Invalid --max-commits value: ${opts.maxCommits}`));
      process.exit(1);
    }

    const result = await runScan({
      cwd: process.cwd(),
      since: opts.since,
      maxCommits,
      github: Boolean(opts.github),
      outPath: opts.out,
    });

    const relIndexPath = path.relative(process.cwd(), result.indexPath) || result.indexPath;
    console.log(
      formatScanSummary(
        VERSION,
        result.index,
        relIndexPath,
        result.elapsedMs,
        Boolean(opts.github),
        result.warnings
      )
    );
  });

program
  .command("check")
  .description("Search the graveyard by file path, directory, keyword, or package name")
  .argument("<query-or-path>", "Path, directory, topic keyword, or package name")
  .option("--limit <n>", "Maximum results to show", "5")
  .option("--json", "Output results as JSON", false)
  .option("--index <path>", "Path to graveyard index JSON")
  .action((queryOrPath: string, opts: { limit: string; json: boolean; index?: string }) => {
    const limit = Number.parseInt(opts.limit, 10) || 5;
    const root = getEffectiveRoot(process.cwd());
    const indexPath = resolveIndexPath(root, opts.index);
    const index = loadIndex(indexPath);

    const looksLikePath =
      queryOrPath.includes("/") ||
      queryOrPath.includes("\\") ||
      queryOrPath.includes(".");

    const matches = searchIndex(index, {
      paths: looksLikePath ? [queryOrPath] : [],
      packages: [queryOrPath],
      keywords: [queryOrPath],
      limit,
    });

    if (opts.json) {
      console.log(JSON.stringify(matches, null, 2));
      return;
    }

    console.log(
      formatMatchCards(matches, `No dead ends found matching "${queryOrPath}".`)
    );
  });

program
  .command("diff")
  .description("Compare working/staged/branch diff and added dependencies against the graveyard")
  .argument("[git-ref]", "Optional git ref to diff against (e.g., main, HEAD~1)")
  .option("--staged", "Inspect staged changes (--cached)", false)
  .option("--min-confidence <level>", "Minimum confidence: high|medium|low", "medium")
  .option("--fail-on <level>", "Exit non-zero if any match meets confidence: high|medium|low")
  .option("--verbose", "Show low-confidence keyword matches", false)
  .option("--json", "Output results as JSON", false)
  .option("--index <path>", "Path to graveyard index JSON")
  .action(
    (
      gitRef: string | undefined,
      opts: {
        staged: boolean;
        minConfidence: string;
        failOn?: string;
        verbose: boolean;
        json: boolean;
        index?: string;
      }
    ) => {
      const root = getRepoRoot(process.cwd());
      const indexPath = resolveIndexPath(root, opts.index);
      const index = loadIndex(indexPath);

      const minConfidence: ConfidenceLevel = opts.verbose
        ? "low"
        : parseConfidence(opts.minConfidence, "--min-confidence");
      const failOn = opts.failOn
        ? parseConfidence(opts.failOn, "--fail-on")
        : undefined;

      const diff = getDiff(root, { ref: gitRef, staged: opts.staged });
      const matches = matchDiffAgainstIndex(index, diff, { minConfidence });

      if (opts.json) {
        console.log(JSON.stringify(matches, null, 2));
      } else {
        console.log(
          formatMatchCards(
            matches,
            `All clear — no ${minConfidence}+ confidence dead-end overlaps in current diff.`
          )
        );
      }

      if (shouldFailOnConfidence(matches, failOn)) {
        process.exitCode = 1;
      }
    }
  );

program
  .command("report")
  .description("Generate a shareable Top N Dead Ends report (Markdown or JSON)")
  .option("--top <n>", "Number of top entries to include", "10")
  .option("--format <md|json>", "Report format: md or json", "md")
  .option("--out <path>", "Write report to a file instead of stdout")
  .option("--index <path>", "Path to graveyard index JSON")
  .action((opts: { top: string; format: string; out?: string; index?: string }) => {
    const top = Number.parseInt(opts.top, 10) || 10;
    const format = opts.format.toLowerCase();
    if (format !== "md" && format !== "json") {
      console.error(pc.red(`Invalid --format "${opts.format}". Expected md or json.`));
      process.exit(1);
    }

    const root = getEffectiveRoot(process.cwd());
    const indexPath = resolveIndexPath(root, opts.index);
    const index = loadIndex(indexPath);

    const output =
      format === "json"
        ? JSON.stringify(
            {
              generatedAt: index.generatedAt,
              commitCount: index.commitCount,
              stats: index.stats,
              top: selectTopEntries(index, top),
            },
            null,
            2
          ) + "\n"
        : formatMarkdownReport(index, top);

    if (opts.out) {
      const outPath = path.isAbsolute(opts.out)
        ? opts.out
        : path.resolve(process.cwd(), opts.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, output, "utf8");
      console.log(pc.green(`Wrote graveyard report to ${outPath}`));
    } else {
      process.stdout.write(output);
    }
  });

program
  .command("mcp")
  .description("Start the stdio MCP server exposing the check_dead_ends tool")
  .option("--index <path>", "Path to graveyard index JSON")
  .action(async (opts: { index?: string }) => {
    await startMcpServer({ cwd: process.cwd(), indexPath: opts.index });
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(pc.red(`Error: ${message}`));
  process.exit(1);
});
