import { afterEach, describe, expect, it } from "vitest";
import { mineDepChurn } from "../src/miners/dep-churn.js";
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

describe("dep-churn miner across 5 manifest formats", () => {
  it("detects added→removed in package.json with lifespan and ignores version-only bumps", () => {
    const repo = createRepo();
    repo.commit({
      message: "init",
      date: "2025-01-01T00:00:00Z",
      files: {
        "package.json": JSON.stringify({
          name: "app",
          dependencies: { express: "^4.18.0" },
        }),
      },
    });
    repo.commit({
      message: "feat: add moment",
      date: "2025-01-02T00:00:00Z",
      files: {
        "package.json": JSON.stringify({
          name: "app",
          dependencies: { express: "^4.18.0", moment: "^2.29.4" },
        }),
      },
    });
    repo.commit({
      message: "chore: bump express version",
      date: "2025-01-05T00:00:00Z",
      files: {
        "package.json": JSON.stringify({
          name: "app",
          dependencies: { express: "^4.21.0", moment: "^2.30.1" },
        }),
      },
    });
    repo.commit({
      message: "refactor: remove moment in favor of date-fns",
      date: "2025-01-12T00:00:00Z",
      files: {
        "package.json": JSON.stringify({
          name: "app",
          dependencies: { express: "^4.21.0", "date-fns": "^3.6.0" },
        }),
      },
    });

    const entries = mineDepChurn(repo.dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.packages).toEqual(["moment"]);
    expect(entries[0]!.lifespanDays).toBe(10);
    expect(entries[0]!.manifest).toBe("package.json");
    expect(entries[0]!.reason).toContain("date-fns");
  });

  it("detects added→removed in requirements.txt and ignores version pins", () => {
    const repo = createRepo();
    repo.commit({
      message: "init reqs",
      date: "2025-02-01T00:00:00Z",
      files: { "requirements.txt": "fastapi==0.100.0\n" },
    });
    repo.commit({
      message: "add celery",
      date: "2025-02-02T00:00:00Z",
      files: { "requirements.txt": "fastapi==0.100.0\ncelery[redis]>=5.3\n" },
    });
    repo.commit({
      message: "bump fastapi",
      date: "2025-02-04T00:00:00Z",
      files: { "requirements.txt": "fastapi==0.115.0\ncelery[redis]>=5.4\n" },
    });
    repo.commit({
      message: "remove celery, too heavy for simple queue",
      date: "2025-02-09T00:00:00Z",
      files: { "requirements.txt": "fastapi==0.115.0\n" },
    });

    const entries = mineDepChurn(repo.dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.packages).toEqual(["celery"]);
    expect(entries[0]!.lifespanDays).toBe(7);
    expect(entries[0]!.manifest).toBe("requirements.txt");
  });

  it("detects added→removed in pyproject.toml (PEP 621 & Poetry) and ignores version bumps", () => {
    const repo = createRepo();
    repo.commit({
      message: "init pyproject",
      date: "2025-03-01T00:00:00Z",
      files: {
        "pyproject.toml": `[project]\nname = "demo"\ndependencies = [\n  "httpx>=0.25",\n]\n`,
      },
    });
    repo.commit({
      message: "add pydantic-settings",
      date: "2025-03-02T00:00:00Z",
      files: {
        "pyproject.toml": `[project]\nname = "demo"\ndependencies = [\n  "httpx>=0.25",\n  "pydantic-settings>=2.0",\n]\n`,
      },
    });
    repo.commit({
      message: "bump httpx",
      date: "2025-03-03T00:00:00Z",
      files: {
        "pyproject.toml": `[project]\nname = "demo"\ndependencies = [\n  "httpx>=0.27",\n  "pydantic-settings>=2.1",\n]\n`,
      },
    });
    repo.commit({
      message: "remove pydantic-settings",
      date: "2025-03-07T00:00:00Z",
      files: {
        "pyproject.toml": `[project]\nname = "demo"\ndependencies = [\n  "httpx>=0.27",\n]\n`,
      },
    });

    const entries = mineDepChurn(repo.dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.packages).toEqual(["pydantic-settings"]);
    expect(entries[0]!.lifespanDays).toBe(5);
    expect(entries[0]!.manifest).toBe("pyproject.toml");
  });

  it("detects added→removed in go.mod and ignores version bumps", () => {
    const repo = createRepo();
    repo.commit({
      message: "init go.mod",
      date: "2025-04-01T00:00:00Z",
      files: {
        "go.mod": "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.0\n)\n",
      },
    });
    repo.commit({
      message: "add redis client",
      date: "2025-04-02T00:00:00Z",
      files: {
        "go.mod":
          "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.0\n\tgithub.com/redis/go-redis/v9 v9.5.0\n)\n",
      },
    });
    repo.commit({
      message: "bump gin",
      date: "2025-04-05T00:00:00Z",
      files: {
        "go.mod":
          "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgithub.com/redis/go-redis/v9 v9.6.0\n)\n",
      },
    });
    repo.commit({
      message: "drop go-redis after pool leak",
      date: "2025-04-12T00:00:00Z",
      files: {
        "go.mod": "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n)\n",
      },
    });

    const entries = mineDepChurn(repo.dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.packages).toEqual(["github.com/redis/go-redis/v9"]);
    expect(entries[0]!.lifespanDays).toBe(10);
    expect(entries[0]!.manifest).toBe("go.mod");
  });

  it("detects added→removed in Cargo.toml and ignores version bumps", () => {
    const repo = createRepo();
    repo.commit({
      message: "init Cargo.toml",
      date: "2025-05-01T00:00:00Z",
      files: {
        "Cargo.toml": `[package]\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1.0.190"\n`,
      },
    });
    repo.commit({
      message: "add anyhow",
      date: "2025-05-02T00:00:00Z",
      files: {
        "Cargo.toml": `[package]\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1.0.190"\nanyhow = "1.0.79"\n`,
      },
    });
    repo.commit({
      message: "bump serde",
      date: "2025-05-04T00:00:00Z",
      files: {
        "Cargo.toml": `[package]\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1.0.200"\nanyhow = "1.0.86"\n`,
      },
    });
    repo.commit({
      message: "remove anyhow in favor of thiserror",
      date: "2025-05-08T00:00:00Z",
      files: {
        "Cargo.toml": `[package]\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1.0.200"\nthiserror = "1.0.61"\n`,
      },
    });

    const entries = mineDepChurn(repo.dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.packages).toEqual(["anyhow"]);
    expect(entries[0]!.lifespanDays).toBe(6);
    expect(entries[0]!.manifest).toBe("Cargo.toml");
  });
});
