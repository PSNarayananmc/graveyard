# graveyard

> Your repo remembers what worked. **`graveyard`** remembers everything that blew up—so neither new hires nor AI agents waste half a day repeating a dead end.

**100% local · Zero native dependencies · Zero API keys · CLI + MCP Server + GitHub Action**

---

## Why `graveyard`?

Every code-memory tool indexes *current code*. Almost none index **rejected, reverted, and abandoned history**.

- **Reverted experiments:** A team switches job locks from Postgres to Redis, hits deadlocks under burst load, and reverts PR #184. Six months later, an engineer or AI agent suggests *"Let's switch our lock to Redis!"*
- **Abandoned libraries:** Someone adds `moment`, rips it out 10 days later due to bundle size, and forgets why. Next sprint, an agent runs `npm install moment` again.
- **Closed-unmerged PR spikes:** A promising refactor fails review because of a latency cliff, gets closed as `wontfix`, and nobody ever finds that thread again.

`graveyard` mines all three automatically into `.graveyard/index.json` in ~1 second—no manual ADRs required—and warns you right when you (or your agent) touch that file, keyword, or dependency.

---

## Quick Start

```bash
# 1. Index your repository's history
npx graveyard scan

# 2. Check a file, directory, keyword, or package before starting work
npx graveyard check src/queue/lock.ts
npx graveyard check moment

# 3. Compare your current diff (and newly added dependencies) against dead ends
npx graveyard diff
npx graveyard diff --staged --fail-on high

# 4. Generate a shareable "Top 10 Dead Ends" report
npx graveyard report --top 10 --format md --out GRAVEYARD_REPORT.md
```

Example output:

```text
$ npx graveyard scan
graveyard v0.1.0 — scanned 4,812 commits in 0.9s
Found: 23 reverted commits · 11 removed packages · 0 GitHub PRs (pass --github to include)
Saved .graveyard/index.json

$ npx graveyard diff
⚠   HIGH  Removed dependency re-introduced: `moment`
   Removed 2025-09-14 (after 412 days) — commit 8f2b10: "Remove moment in favor of date-fns (-68KB bundle)"

⚠   HIGH  Revert overlap in 2 files: src/queue/lock.ts, src/queue/worker.ts
   Reverted 2026-04-12 — "Revert: switch job lock from Postgres advisory lock to Redis" (PR #184)
   Reason: Deadlocked under burst traffic when worker restarted mid-heartbeat.
```

---

## What It Mines

1. **Git Reverts (`git-reverts.ts`)** — Parses `Revert "..."` commits, follows `This reverts commit <sha>.` to fetch the original commit's files, author, and PR number, extracts the revert's stated reason, and detects **revert-of-a-revert** (re-applied) commits so it never cries wolf.
2. **Dependency Churn (`dep-churn.ts`)** — Walks git history across:
   - `package.json`
   - `requirements.txt`
   - `pyproject.toml` (PEP 621 & Poetry)
   - `go.mod`
   - `Cargo.toml`
   Flags packages that were **added and later removed** with lifespan in days and commit reason. Version-only bumps are never flagged.
3. **Closed-Unmerged GitHub PRs (`--github`)** — Optional enrichment using authenticated `gh` CLI or `GITHUB_TOKEN`. Skips bots (`dependabot`, `renovate`, `[bot]`), trivial bumps, and `stale`/`duplicate` auto-closes. Falls back gracefully if unauthenticated.

### Noise Filtering & Ranking

- Automatically drops `dependabot`, `renovate`, `chore: bump`, lockfile-only reverts, and re-applied reverts.
- Uses deterministic pure-TypeScript **exact package match + path-prefix overlap + BM25** scoring (zero native build steps, instant `npx`, private and offline).

---

## CLI Reference

```text
graveyard scan [options]
  --since <date|ref>         Limit git history window (e.g., "2 years ago")
  --max-commits <n>          Default: 5000
  --github                   Also mine closed-unmerged PRs (uses gh or GITHUB_TOKEN)
  --out <path>               Default: .graveyard/index.json

graveyard check <query-or-path> [--limit 5] [--json] [--index <path>]

graveyard diff [git-ref]
  --staged                   Inspect staged changes (--cached)
  --min-confidence <level>   high | medium | low (default: medium)
  --fail-on <level>          Exit non-zero if a match meets confidence
  --verbose                  Show low-confidence keyword matches
  --json                     Machine-readable JSON output

graveyard report [--top 10] [--format md|json] [--out <path>]

graveyard mcp [--index <path>]
```

### Match Confidence Rules (`graveyard diff`)

- **HIGH:** Newly added dependency in diff **exactly matches** a previously removed package, **OR** ≥ 2 touched files overlap a `revert` commit with an explicit reason.
- **MEDIUM:** Single touched file overlaps a `revert` commit or closed-unmerged PR.
- **LOW:** Keyword-only match (shown only with `--verbose` or `--min-confidence low`).

---

## MCP Server (Claude Code, Cursor, etc.)

Add `graveyard` to your MCP configuration so AI agents check dead ends before editing modules or installing packages:

```json
{
  "mcpServers": {
    "graveyard": {
      "command": "npx",
      "args": ["-y", "graveyard", "mcp"]
    }
  }
}
```

### Exposed Tool: `check_dead_ends`

- **Input:** `{ paths?: string[], packages?: string[], keywords?: string[], limit?: number }`
- **Output:** JSON array of ranked matches (`id`, `kind`, `title`, `reason`, `date`, `files`, `packages`, `confidence`, `url`).

---

## GitHub Action

```yaml
name: Graveyard Check
on: [pull_request]

jobs:
  dead-ends:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: ./ # or <owner>/graveyard@v0.1.0
        with:
          min-confidence: medium
          fail-on: none # set to "high" to gate PRs
```

---

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

[MIT](LICENSE)
