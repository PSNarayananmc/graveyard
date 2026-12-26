import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { getRepoRoot } from "./git.js";
import { loadIndex, resolveIndexPath, searchIndex } from "./index-store.js";
import type { GraveyardIndex } from "./types.js";

const CheckDeadEndsInputSchema = z.object({
  paths: z.array(z.string()).optional(),
  packages: z.array(z.string()).optional(),
  keywords: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export interface McpToolMatchItem {
  id: string;
  kind: string;
  title: string;
  reason: string;
  date: string;
  files: string[];
  packages: string[];
  confidence: string;
  url?: string;
}

export function queryDeadEndsForMcp(
  index: GraveyardIndex,
  rawArgs: unknown
): McpToolMatchItem[] {
  const input = CheckDeadEndsInputSchema.parse(rawArgs ?? {});
  const matches = searchIndex(index, {
    paths: input.paths,
    packages: input.packages,
    keywords: input.keywords,
    limit: input.limit ?? 5,
  });

  return matches.map((m) => ({
    id: m.entry.id,
    kind: m.entry.kind,
    title: m.entry.title,
    reason: m.entry.reason,
    date: m.entry.date,
    files: m.entry.files,
    packages: m.entry.packages,
    confidence: m.confidence,
    ...(m.entry.url ? { url: m.entry.url } : {}),
  }));
}

export function createGraveyardMcpServer(opts?: {
  cwd?: string;
  indexPath?: string;
}): Server {
  const server = new Server(
    {
      name: "graveyard",
      version: "0.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  const loadRepoIndex = (): GraveyardIndex => {
    const cwd = opts?.cwd ?? process.cwd();
    const repoRoot = (() => {
      try {
        return getRepoRoot(cwd);
      } catch {
        return cwd;
      }
    })();
    const indexPath = resolveIndexPath(repoRoot, opts?.indexPath);
    return loadIndex(indexPath);
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: "check_dead_ends",
          description:
            "Search the repository's graveyard index (.graveyard/index.json) for reverted commits, removed dependencies, and closed-unmerged PRs before editing files or adding packages.",
          inputSchema: {
            type: "object",
            properties: {
              paths: {
                type: "array",
                items: { type: "string" },
                description: "File paths or directories you plan to touch.",
              },
              packages: {
                type: "array",
                items: { type: "string" },
                description: "Package/dependency names you plan to add or use.",
              },
              keywords: {
                type: "array",
                items: { type: "string" },
                description: "Topic keywords describing the proposed change or design.",
              },
              limit: {
                type: "number",
                description: "Maximum number of dead-end matches to return (default: 5).",
              },
            },
          },
        },
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== "check_dead_ends") {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Unknown tool: ${request.params.name}`,
          },
        ],
      };
    }

    try {
      const index = loadRepoIndex();
      const results = queryDeadEndsForMcp(index, request.params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(results, null, 2),
          },
        ],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: message,
          },
        ],
      };
    }
  });

  return server;
}

export async function startMcpServer(opts?: {
  cwd?: string;
  indexPath?: string;
}): Promise<void> {
  const server = createGraveyardMcpServer(opts);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
