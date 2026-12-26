import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildMultiFeatureRepo, type TempGitRepo } from "./repo-builder.js";

const CLI_BIN = path.resolve(process.cwd(), "dist/cli.js");
const repos: TempGitRepo[] = [];

function trackRepo(repo: TempGitRepo): TempGitRepo {
  repos.push(repo);
  return repo;
}

afterEach(() => {
  while (repos.length > 0) {
    repos.pop()?.cleanup();
  }
});

describe("CLI end-to-end", () => {
  it("runs scan, check, diff, and report against a real git repo", () => {
    const repo = trackRepo(buildMultiFeatureRepo());

    // 1. scan
    const scanOut = execFileSync(process.execPath, [CLI_BIN, "scan"], {
      cwd: repo.dir,
      encoding: "utf8",
    });
    expect(scanOut).toContain("graveyard v0.1.0");
    expect(scanOut).toContain("1 reverted commits");
    expect(scanOut).toContain("1 removed packages");
    expect(fs.existsSync(path.join(repo.dir, ".graveyard", "index.json"))).toBe(true);

    // 2. check (JSON)
    const checkOut = execFileSync(
      process.execPath,
      [CLI_BIN, "check", "moment", "--json"],
      { cwd: repo.dir, encoding: "utf8" }
    );
    const checkJson = JSON.parse(checkOut) as Array<{ confidence: string; entry: { packages: string[] } }>;
    expect(checkJson.length).toBeGreaterThanOrEqual(1);
    expect(checkJson[0]!.confidence).toBe("high");
    expect(checkJson[0]!.entry.packages).toContain("moment");

    // 3. report (Markdown)
    const reportOut = execFileSync(
      process.execPath,
      [CLI_BIN, "report", "--top", "10", "--format", "md"],
      { cwd: repo.dir, encoding: "utf8" }
    );
    expect(reportOut).toContain("# Graveyard Report — Top");
    expect(reportOut).toContain("moment");
    expect(reportOut).toContain("Redis");

    // 4. diff: re-add moment and touch both reverted queue files -> HIGH matches
    repo.writeFile(
      "package.json",
      JSON.stringify(
        {
          name: "demo-app",
          version: "1.0.0",
          dependencies: {
            express: "^4.19.2",
            "date-fns": "^3.6.0",
            moment: "^2.30.1",
          },
        },
        null,
        2
      )
    );
    repo.writeFile("src/queue/lock.ts", "export const lock = 'redis-again';\n");
    repo.writeFile("src/queue/worker.ts", "export const worker = () => 'redis-again';\n");

    const diffOut = execFileSync(process.execPath, [CLI_BIN, "diff", "--json"], {
      cwd: repo.dir,
      encoding: "utf8",
    });
    const diffJson = JSON.parse(diffOut) as Array<{ confidence: string; entry: { kind: string } }>;
    expect(diffJson.some((m) => m.confidence === "high" && m.entry.kind === "dep_removed")).toBe(true);
    expect(diffJson.some((m) => m.confidence === "high" && m.entry.kind === "revert")).toBe(true);

    // 5. diff --fail-on high exits with non-zero code
    let exitCode = 0;
    try {
      execFileSync(process.execPath, [CLI_BIN, "diff", "--fail-on", "high"], {
        cwd: repo.dir,
        encoding: "utf8",
      });
    } catch (err: unknown) {
      exitCode = (err as { status?: number }).status ?? 1;
    }
    expect(exitCode).toBe(1);
  });

  it("exposes check_dead_ends via MCP stdio protocol", async () => {
    const repo = trackRepo(buildMultiFeatureRepo());
    execFileSync(process.execPath, [CLI_BIN, "scan"], {
      cwd: repo.dir,
      encoding: "utf8",
    });

    const responses = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const child = spawn(process.execPath, [CLI_BIN, "mcp"], {
        cwd: repo.dir,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const collected: Array<Record<string, unknown>> = [];
      let buffer = "";

      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`MCP stdio test timed out. Collected: ${JSON.stringify(collected)}`));
      }, 5000);

      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            collected.push(JSON.parse(trimmed) as Record<string, unknown>);
          } catch {
            // ignore non-JSON output
          }
        }
        if (collected.length >= 3) {
          clearTimeout(timeout);
          child.kill();
          resolve(collected);
        }
      });

      child.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });

      const send = (msg: Record<string, unknown>) => {
        child.stdin.write(JSON.stringify(msg) + "\n");
      };

      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "vitest", version: "1.0.0" },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "check_dead_ends",
          arguments: {
            paths: ["src/queue/lock.ts"],
            packages: ["moment"],
            limit: 5,
          },
        },
      });
    });

    const listResp = responses.find((r) => r.id === 2) as
      | { result?: { tools?: Array<{ name: string }> } }
      | undefined;
    expect(listResp?.result?.tools?.some((t) => t.name === "check_dead_ends")).toBe(true);

    const callResp = responses.find((r) => r.id === 3) as
      | { result?: { content?: Array<{ type: string; text: string }> } }
      | undefined;
    const text = callResp?.result?.content?.[0]?.text ?? "[]";
    const items = JSON.parse(text) as Array<{ kind: string; confidence: string; packages: string[] }>;
    expect(items.some((i) => i.kind === "dep_removed" && i.confidence === "high" && i.packages.includes("moment"))).toBe(true);
    expect(items.some((i) => i.kind === "revert")).toBe(true);
  });
});
