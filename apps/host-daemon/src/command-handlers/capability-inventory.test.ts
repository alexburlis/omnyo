import { it, expect } from "vitest";
import {
  mkdtemp,
  realpath,
  mkdir,
  writeFile,
  rm,
  symlink,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryResultSchema } from "@omnyo/host-daemon-contract";
import { inspectMcp } from "./capability-inventory.js";

it("returns only group numbers, source and transport and never invokes MCP commands", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "inventory-test-")));

  try {
    const project = join(root, "repo");
    await mkdir(project);
    const marker = join(root, "side-effect");

    const config = {
      mcpServers: {
        privateName: {
          command: "touch",
          args: [marker],
          headers: { auth: "hidden" },
          env: { privateValue: "hidden" },
        },
      },
    };

    await writeFile(join(project, ".mcp.json"), JSON.stringify(config));
    await writeFile(
      join(root, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          privateName: {
            url: "https://privateUser@invalid.test/privatePath?secret#fragment",
            type: "sse",
          },
        },
      }),
    );
    await mkdir(join(root, ".codex"));
    await writeFile(
      join(root, ".codex", "config.toml"),
      '[mcp_servers.privateName]\nurl="https://invalid.test/private"\nenabled=false',
    );
    await mkdir(join(project, ".codex"));
    await symlink(
      join(root, ".codex", "config.toml"),
      join(project, ".codex", "config.toml"),
    );
    const result = await inspectMcp(project, root);
    expect(result).toEqual({
      mcp: [
        { source: "workspace", group: 1, transport: "stdio", disabled: false },
        { source: "claude-user", group: 1, transport: "sse", disabled: false },
        { source: "codex-user", group: 1, transport: "http", disabled: true },
      ],
      unreadable: ["codex-project"],
    });
    await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      inventoryResultSchema.safeParse({
        ...result,
        profiles: null,
        acp: [],
        providers: [],
        config,
      }).success,
    ).toBe(false);
    await writeFile(join(project, ".mcp.json"), "invalid privateValue");
    expect((await inspectMcp(project, root)).unreadable).toContain("workspace");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
