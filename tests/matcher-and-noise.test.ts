import { describe, expect, it } from "vitest";
import { matchDiffAgainstIndex, shouldFailOnConfidence } from "../src/matcher.js";
import { filterEntries } from "../src/noise-filter.js";
import type { GraveyardEntry, GraveyardIndex } from "../src/types.js";

function makeIndex(entries: GraveyardEntry[]): GraveyardIndex {
  return {
    version: "1",
    generatedAt: "2026-04-12T00:00:00.000Z",
    repoRoot: "/tmp/demo",
    commitCount: 100,
    stats: {
      reverts: entries.filter((e) => e.kind === "revert").length,
      depRemovals: entries.filter((e) => e.kind === "dep_removed").length,
      closedPrs: entries.filter((e) => e.kind === "closed_pr").length,
      filtered: 0,
    },
    entries,
  };
}

const sampleEntries: GraveyardEntry[] = [
  {
    id: "dep_moment_8f2b10a",
    kind: "dep_removed",
    title: "Removed dependency: moment",
    reason: "Remove moment in favor of date-fns (-68KB bundle)",
    originalCommit: "1111111",
    revertCommit: "8f2b10a",
    date: "2025-09-14",
    author: "alice",
    files: ["package.json"],
    packages: ["moment"],
    keywords: ["moment", "date-fns", "bundle"],
    severity: "high",
    lifespanDays: 412,
    manifest: "package.json",
  },
  {
    id: "rev_a91f3c9",
    kind: "revert",
    title: "Switch job lock from Postgres advisory lock to Redis",
    reason: "Deadlocked under burst traffic when worker restarted mid-heartbeat.",
    originalCommit: "4d2e11a",
    revertCommit: "a91f3c9",
    date: "2026-04-12",
    author: "alice",
    files: ["src/queue/lock.ts", "src/queue/worker.ts"],
    packages: [],
    prNumber: 184,
    keywords: ["redis", "lock", "deadlock", "heartbeat", "queue"],
    severity: "high",
  },
  {
    id: "pr_212",
    kind: "closed_pr",
    title: "Rewrite router with custom regex tree",
    reason: "Measured 12% slower tail latency on route matching.",
    date: "2026-03-01",
    author: "bob",
    files: ["src/http/router.ts"],
    packages: [],
    prNumber: 212,
    keywords: ["router", "regex", "latency"],
    severity: "medium",
  },
];

describe("noise filter", () => {
  it("drops dependabot, renovate, trivial chore bumps, lockfile-only reverts, and reapplied reverts", () => {
    const noisy: GraveyardEntry[] = [
      {
        ...sampleEntries[1]!,
        id: "bot_1",
        author: "dependabot[bot]",
      },
      {
        ...sampleEntries[1]!,
        id: "bot_2",
        author: "renovate-bot",
      },
      {
        ...sampleEntries[1]!,
        id: "bump_1",
        title: "chore(deps): bump lodash from 4.17.20 to 4.17.21",
      },
      {
        ...sampleEntries[1]!,
        id: "lock_1",
        files: ["package-lock.json", "yarn.lock"],
      },
      {
        ...sampleEntries[1]!,
        id: "reapp_1",
        reapplied: true,
        reappliedByCommit: "abc1234",
      },
      sampleEntries[0]!,
    ];

    const { entries, filteredCount } = filterEntries(noisy);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.id).toBe("dep_moment_8f2b10a");
    expect(filteredCount).toBe(5);
  });
});

describe("diff matcher confidence rules", () => {
  const index = makeIndex(sampleEntries);

  it("assigns HIGH when re-adding a removed dependency", () => {
    const matches = matchDiffAgainstIndex(index, {
      files: ["package.json"],
      addedPackages: ["moment"],
      keywords: ["moment"],
      diffText: '+ "moment": "^2.30.1"',
    });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.confidence).toBe("high");
    expect(matches[0]!.matchedPackages).toEqual(["moment"]);
    expect(shouldFailOnConfidence(matches, "high")).toBe(true);
  });

  it("does NOT fire HIGH when editing package.json without re-adding a removed dep", () => {
    const matches = matchDiffAgainstIndex(
      index,
      {
        files: ["package.json"],
        addedPackages: ["zod"],
        keywords: ["zod"],
        diffText: '+ "zod": "^3.24.0"',
      },
      { minConfidence: "medium" }
    );

    expect(matches).toHaveLength(0);
  });

  it("assigns HIGH when >= 2 files overlap a revert with explicit reason", () => {
    const matches = matchDiffAgainstIndex(index, {
      files: ["src/queue/lock.ts", "src/queue/worker.ts"],
      addedPackages: [],
      keywords: [],
      diffText: "",
    });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.confidence).toBe("high");
    expect(matches[0]!.matchedFiles).toEqual(["src/queue/lock.ts", "src/queue/worker.ts"]);
  });

  it("assigns MEDIUM when 1 file overlaps a revert or closed PR", () => {
    const revertMatch = matchDiffAgainstIndex(index, {
      files: ["src/queue/lock.ts"],
      addedPackages: [],
      keywords: [],
      diffText: "",
    });
    expect(revertMatch).toHaveLength(1);
    expect(revertMatch[0]!.confidence).toBe("medium");
    expect(shouldFailOnConfidence(revertMatch, "high")).toBe(false);
    expect(shouldFailOnConfidence(revertMatch, "medium")).toBe(true);

    const prMatch = matchDiffAgainstIndex(index, {
      files: ["src/http/router.ts"],
      addedPackages: [],
      keywords: [],
      diffText: "",
    });
    expect(prMatch).toHaveLength(1);
    expect(prMatch[0]!.confidence).toBe("medium");
  });

  it("hides LOW keyword-only matches unless minConfidence is low", () => {
    const defaultMatches = matchDiffAgainstIndex(index, {
      files: ["src/unrelated.ts"],
      addedPackages: [],
      keywords: ["heartbeat", "deadlock"],
      diffText: "",
    });
    expect(defaultMatches).toHaveLength(0);

    const verboseMatches = matchDiffAgainstIndex(
      index,
      {
        files: ["src/unrelated.ts"],
        addedPackages: [],
        keywords: ["heartbeat", "deadlock"],
        diffText: "",
      },
      { minConfidence: "low" }
    );
    expect(verboseMatches).toHaveLength(1);
    expect(verboseMatches[0]!.confidence).toBe("low");
  });
});
