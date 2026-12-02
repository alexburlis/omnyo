import { forkSession } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  claudeConfigDirectory,
  readClaudeForkBoundary,
} from "./session-fork.js";

describe("readClaudeForkBoundary", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.unstubAllEnvs();

    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function writeTranscript(args: {
    sessionId: string;
    texts: string[];
    timestamps: string[];
  }): { configDirectory: string; transcriptDir: string } {
    const configDirectory = mkdtempSync(join(tmpdir(), "omnyo-claude-fork-"));
    tempDirs.push(configDirectory);
    const transcriptDir = join(configDirectory, "projects", "-tmp-worktree");
    mkdirSync(transcriptDir, { recursive: true });
    const uuids = args.texts.map(() => randomUUID());
    writeFileSync(
      join(transcriptDir, `${args.sessionId}.jsonl`),
      args.texts
        .map((text, index) =>
          JSON.stringify({
            type: index % 2 === 0 ? "user" : "assistant",
            uuid: uuids[index],
            parentUuid: index === 0 ? null : uuids[index - 1],
            sessionId: args.sessionId,
            cwd: "/tmp/worktree",
            isSidechain: false,
            timestamp: args.timestamps[index],
            message: {
              role: index % 2 === 0 ? "user" : "assistant",
              content: text,
            },
          }),
        )
        .join("\n") + "\n",
    );

    return { configDirectory, transcriptDir };
  }

  it("returns null for a session that did not start as a fork", async () => {
    const sessionId = randomUUID();

    const { configDirectory } = writeTranscript({
      sessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });

    await expect(
      readClaudeForkBoundary(configDirectory, sessionId),
    ).resolves.toBeNull();
    await expect(
      readClaudeForkBoundary(configDirectory, randomUUID()),
    ).resolves.toBeNull();
  });

  it("returns the fork time of a forked session, not the time of its own later messages", async () => {
    const sourceSessionId = randomUUID();

    const { configDirectory, transcriptDir } = writeTranscript({
      sessionId: sourceSessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });

    vi.stubEnv("CLAUDE_CONFIG_DIR", configDirectory);
    const before = new Date().toISOString();
    const { sessionId: forkedSessionId } = await forkSession(sourceSessionId);
    const after = new Date().toISOString();
    const forkedTranscript = join(transcriptDir, `${forkedSessionId}.jsonl`);
    writeFileSync(
      forkedTranscript,
      `${readFileSync(forkedTranscript, "utf8")}${JSON.stringify({
        type: "user",
        uuid: randomUUID(),
        sessionId: forkedSessionId,
        timestamp: "2099-01-01T00:00:00.000Z",
        message: { role: "user", content: "side chat question" },
      })}\n`,
    );

    const boundary = await readClaudeForkBoundary(
      configDirectory,
      forkedSessionId,
    );

    expect(boundary).not.toBeNull();
    expect(boundary! >= before && boundary! <= after).toBe(true);
    await expect(
      readClaudeForkBoundary(configDirectory, sourceSessionId),
    ).resolves.toBeNull();
  });
});

describe("claudeConfigDirectory", () => {
  const cwd = resolve("/workspace");

  it("defaults to ~/.claude when CLAUDE_CONFIG_DIR is absent or empty", () => {
    expect(claudeConfigDirectory({}, cwd)).toBe(join(homedir(), ".claude"));
    expect(claudeConfigDirectory({ CLAUDE_CONFIG_DIR: "" }, cwd)).toBe(
      join(homedir(), ".claude"),
    );
  });

  it("resolves relative CLAUDE_CONFIG_DIR against cwd", () => {
    expect(
      claudeConfigDirectory({ CLAUDE_CONFIG_DIR: ".claude-profile" }, cwd),
    ).toBe(resolve(cwd, ".claude-profile"));
  });
});
