import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface CommitOpts {
  message: string;
  authorName?: string;
  authorEmail?: string;
  date?: string; // ISO date e.g. 2025-09-01T12:00:00Z
  files: Record<string, string>;
}

export class TempGitRepo {
  public readonly dir: string;

  constructor(prefix = "graveyard-test-") {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    this.git(["init"]);
    this.git(["config", "user.name", "Alice Dev"]);
    this.git(["config", "user.email", "alice@example.com"]);
    this.git(["config", "commit.gpgsign", "false"]);
  }

  public git(args: string[], extraEnv?: Record<string, string>): string {
    return execFileSync("git", args, {
      cwd: this.dir,
      encoding: "utf8",
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }

  public writeFile(relPath: string, content: string): void {
    const abs = path.join(this.dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  public commit(opts: CommitOpts): string {
    for (const [relPath, content] of Object.entries(opts.files)) {
      this.writeFile(relPath, content);
    }
    this.git(["add", "-A"]);

    const env: Record<string, string> = {};
    if (opts.authorName) {
      env.GIT_AUTHOR_NAME = opts.authorName;
      env.GIT_COMMITTER_NAME = opts.authorName;
    }
    if (opts.authorEmail) {
      env.GIT_AUTHOR_EMAIL = opts.authorEmail;
      env.GIT_COMMITTER_EMAIL = opts.authorEmail;
    }
    if (opts.date) {
      env.GIT_AUTHOR_DATE = opts.date;
      env.GIT_COMMITTER_DATE = opts.date;
    }

    this.git(["commit", "-m", opts.message], env);
    return this.git(["rev-parse", "HEAD"]);
  }

  public revert(sha: string, opts?: { message?: string; date?: string }): string {
    const env: Record<string, string> = {};
    if (opts?.date) {
      env.GIT_AUTHOR_DATE = opts.date;
      env.GIT_COMMITTER_DATE = opts.date;
    }

    this.git(["revert", "--no-edit", sha], env);
    if (opts?.message) {
      this.git(["commit", "--amend", "-m", opts.message], env);
    }
    return this.git(["rev-parse", "HEAD"]);
  }

  public cleanup(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

export function buildMultiFeatureRepo(): TempGitRepo {
  const repo = new TempGitRepo("graveyard-full-");

  repo.commit({
    message: "chore: initial scaffold",
    date: "2025-01-01T10:00:00Z",
    files: {
      "README.md": "# demo\n",
      "src/queue/lock.ts": "export const lock = 'postgres';\n",
      "src/queue/worker.ts": "export const worker = () => {};\n",
      "package.json": JSON.stringify(
        {
          name: "demo-app",
          version: "1.0.0",
          dependencies: {
            express: "^4.18.0",
          },
        },
        null,
        2
      ),
    },
  });

  // Add a library (moment) and later remove it after 10 days
  repo.commit({
    message: "feat: add moment for date formatting",
    date: "2025-01-05T10:00:00Z",
    files: {
      "package.json": JSON.stringify(
        {
          name: "demo-app",
          version: "1.0.0",
          dependencies: {
            express: "^4.18.0",
            moment: "^2.29.4",
          },
        },
        null,
        2
      ),
    },
  });

  // Version bump only on express (must NEVER be flagged)
  repo.commit({
    message: "chore(deps): bump express from 4.18.0 to 4.19.2",
    date: "2025-01-10T10:00:00Z",
    files: {
      "package.json": JSON.stringify(
        {
          name: "demo-app",
          version: "1.0.0",
          dependencies: {
            express: "^4.19.2",
            moment: "^2.29.4",
          },
        },
        null,
        2
      ),
    },
  });

  // Remove moment and replace with date-fns
  repo.commit({
    message: "refactor: remove moment in favor of date-fns (-68KB bundle)",
    date: "2025-01-15T10:00:00Z",
    files: {
      "package.json": JSON.stringify(
        {
          name: "demo-app",
          version: "1.0.0",
          dependencies: {
            express: "^4.19.2",
            "date-fns": "^3.6.0",
          },
        },
        null,
        2
      ),
    },
  });

  // Experiment switched lock to Redis across 2 files -> reverted with explicit reason
  const redisCommit = repo.commit({
    message: "feat: switch job lock from Postgres advisory lock to Redis (#184)",
    date: "2025-02-01T10:00:00Z",
    files: {
      "src/queue/lock.ts": "export const lock = 'redis';\n",
      "src/queue/worker.ts": "export const worker = () => 'redis-heartbeat';\n",
    },
  });

  const shortRedis = redisCommit.slice(0, 7);
  repo.revert(redisCommit, {
    date: "2025-02-03T10:00:00Z",
    message: [
      `Revert "feat: switch job lock from Postgres advisory lock to Redis (#184)"`,
      "",
      `This reverts commit ${redisCommit}.`,
      "",
      "Deadlocked under burst traffic when worker restarted mid-heartbeat.",
    ].join("\n"),
  });
  void shortRedis;

  return repo;
}
