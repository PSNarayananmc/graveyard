import { afterEach, describe, expect, it } from "vitest";
import { mineGitReverts } from "../src/miners/git-reverts.js";
import { filterEntries } from "../src/noise-filter.js";
import { TempGitRepo } from "./repo-builder.js";

const repos: TempGitRepo[] = [];

function createRepo(): TempGitRepo {
  const r = new TempGitRepo();
  repos.push(r);
  return r;
}

afterEach(() => {
  while (repos.length > 0) {
    repos.pop()?.cleanup();
  }
});

describe("git-reverts miner", () => {
  it("parses standard git revert and extracts original commit, files, PR number, and reason", () => {
    const repo = createRepo();
    repo.commit({
      message: "init",
      date: "2025-01-01T00:00:00Z",
      files: {
        "src/queue/lock.ts": "export const v = 1;\n",
        "src/queue/worker.ts": "export const w = 1;\n",
      },
    });

    const badSha = repo.commit({
      message: "feat: switch job lock to Redis (#184)",
      date: "2025-01-02T00:00:00Z",
      files: {
        "src/queue/lock.ts": "export const v = 'redis';\n",
        "src/queue/worker.ts": "export const w = 'redis';\n",
      },
    });

    repo.revert(badSha, {
      date: "2025-01-03T00:00:00Z",
      message: [
        `Revert "feat: switch job lock to Redis (#184)"`,
        "",
        `This reverts commit ${badSha}.`,
        "",
        "Deadlocked under burst load when worker restarted mid-heartbeat.",
      ].join("\n"),
    });

    const entries = mineGitReverts(repo.dir, {
      githubRepoUrl: "https://github.com/org/repo",
    });

    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.kind).toBe("revert");
    expect(entry.originalCommit).toBe(badSha.slice(0, 7));
    expect(entry.title).toContain("switch job lock to Redis");
    expect(entry.reason).toContain("Deadlocked under burst load");
    expect(entry.files).toEqual(["src/queue/lock.ts", "src/queue/worker.ts"]);
    expect(entry.prNumber).toBe(184);
    expect(entry.severity).toBe("high");
    expect(entry.url).toBe("https://github.com/org/repo/pull/184");
    expect(entry.reapplied).toBe(false);
  });

  it("handles revert-of-a-revert (double revert) and marks it reapplied so it is filtered out", () => {
    const repo = createRepo();
    repo.commit({
      message: "init",
      date: "2025-01-01T00:00:00Z",
      files: { "src/feature.ts": "export const enabled = false;\n" },
    });

    const featSha = repo.commit({
      message: "feat: enable new cache",
      date: "2025-01-02T00:00:00Z",
      files: { "src/feature.ts": "export const enabled = true;\n" },
    });

    const revertSha = repo.revert(featSha, {
      date: "2025-01-03T00:00:00Z",
      message: [
        `Revert "feat: enable new cache"`,
        "",
        `This reverts commit ${featSha}.`,
        "",
        "Temporary rollback during deploy.",
      ].join("\n"),
    });

    // Re-apply by reverting the revert
    repo.revert(revertSha, {
      date: "2025-01-04T00:00:00Z",
      message: [
        `Revert "Revert \\"feat: enable new cache\\""`,
        "",
        `This reverts commit ${revertSha}.`,
        "",
        "Root cause was unrelated config issue; re-applying.",
      ].join("\n"),
    });

    const raw = mineGitReverts(repo.dir);
    expect(raw.length).toBeGreaterThanOrEqual(1);
    expect(raw.some((e) => e.reapplied === true)).toBe(true);

    const { entries, filteredCount } = filterEntries(raw);
    expect(entries).toHaveLength(0);
    expect(filteredCount).toBeGreaterThanOrEqual(1);
  });

  it("gracefully handles a revert commit referencing a missing/unknown SHA", () => {
    const repo = createRepo();
    repo.commit({
      message: "init",
      date: "2025-01-01T00:00:00Z",
      files: { "src/app.ts": "export const ok = true;\n" },
    });

    repo.commit({
      message: [
        'Revert "feat: ghost commit from rewritten history"',
        "",
        "This reverts commit deadbeef1234567890abcdef1234567890abcdef.",
        "",
        "Broke integration tests.",
      ].join("\n"),
      date: "2025-01-02T00:00:00Z",
      files: { "src/app.ts": "export const ok = false;\n" },
    });

    const entries = mineGitReverts(repo.dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.originalCommit).toBe("deadbee");
    expect(entries[0]!.reason).toContain("Broke integration tests.");
    expect(entries[0]!.files).toEqual(["src/app.ts"]);
  });
});
