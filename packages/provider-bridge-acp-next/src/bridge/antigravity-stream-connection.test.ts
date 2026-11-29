import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildAntigravityStreamArgs,
  createAntigravityStreamConnection,
  formatAntigravityStreamPromptContent,
} from "./antigravity-stream-connection.js";

describe("antigravity stream connection", () => {
  it("builds CLI stream-json args without acp subcommand", () => {
    const args = buildAntigravityStreamArgs({
      cwd: "/tmp/work",
      orchestratorModelSlug: "gemini-pro-orchestrator-neon",
      settingsJson:
        '{"orchestrator":{"planner":"Gemini 4 Neon (XHigh)","executor":"Gemini 4 Carbon (Medium)"}}',
      permissionMode: "full",
      workspaceWriteRoots: ["/tmp/work", "/tmp/extra"],
      resumeConversationId: "conv-123",
    });

    expect(args).toEqual([
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--model",
      "gemini-pro-orchestrator-neon",
      "--settings",
      '{"orchestrator":{"planner":"Gemini 4 Neon (XHigh)","executor":"Gemini 4 Carbon (Medium)"}}',
      "--conversation",
      "conv-123",
      "--dangerously-skip-permissions",
      "--add-dir",
      "/tmp/extra",
    ]);
    expect(args).not.toContain("acp");
  });

  it("maps permissionMode and promptMode into stream-json CLI flags", () => {
    const base = {
      cwd: "/tmp/work",
      orchestratorModelSlug: "gemini-pro-orchestrator-neon",
      settingsJson: "{}",
    };

    expect(
      buildAntigravityStreamArgs({ ...base, permissionMode: "accept-edits" }),
    ).toEqual(expect.arrayContaining(["--mode", "accept-edits"]));

    expect(
      buildAntigravityStreamArgs({ ...base, permissionMode: "auto" }),
    ).toEqual(expect.arrayContaining(["--mode", "auto"]));

    const planArgs = buildAntigravityStreamArgs({
      ...base,
      permissionMode: "full",
      promptMode: "plan",
    });

    expect(planArgs).toEqual(expect.arrayContaining(["--mode", "plan"]));
    expect(planArgs).not.toContain("--dangerously-skip-permissions");
  });

  it("formats text and file links for stream-json stdin messages", () => {
    expect(
      formatAntigravityStreamPromptContent([
        { type: "text", text: "Hello" },
        { type: "resource_link", uri: "file:///tmp/a.txt", name: "a.txt" },
      ]),
    ).toBe("Hello\n\n[attached file (a.txt): /tmp/a.txt]");
  });

  it("drives initialize, session/new, streaming tool+text updates, and session/prompt result", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "omnyo-agy-stream-test-"));
    const scriptPath = path.join(tempDir, "fake-agy.mjs");

    writeFileSync(
      scriptPath,
      [
        'import { createInterface } from "node:readline";',
        'process.stdout.write(JSON.stringify({ event: "init", conversation_id: "conv_stream_1", init: { model: "gemini-pro-orchestrator-neon" } }) + "\\n");',
        "const rl = createInterface({ input: process.stdin });",
        'rl.on("line", (line) => {',
        "  const msg = JSON.parse(line);",
        '  const content = msg.message?.content ?? "";',
        '  process.stdout.write(JSON.stringify({ event: "step_update", step_update: { conversation_id: "conv_stream_1", step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "echo hi" } } } }) + "\\n");',
        '  process.stdout.write(JSON.stringify({ event: "step_update", step_update: { conversation_id: "conv_stream_1", step_index: 1, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "echo hi" }, output: "hi\\n" } } }) + "\\n");',
        '  process.stdout.write(JSON.stringify({ event: "step_update", step_update: { conversation_id: "conv_stream_1", step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "Echoed: " + content } }) + "\\n");',
        '  process.stdout.write(JSON.stringify({ event: "result", result: { conversation_id: "conv_stream_1", status: "SUCCESS", response: "Echoed: " + content } }) + "\\n");',
        "});",
      ].join("\n"),
    );

    const notifications: Array<{ method: string; params: unknown }> = [];

    const runnerScript = path.join(tempDir, "fake-agy.sh");
    writeFileSync(
      runnerScript,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`,
      { mode: 0o755 },
    );

    const conn2 = createAntigravityStreamConnection({
      command: runnerScript,
      cwd: tempDir,
      env: process.env,
      recordThreadId: null,
      orchestratorModelSlug: "gemini-pro-orchestrator-neon",
      settingsJson: "{}",
      permissionMode: "accept-edits",
      configOptions: [],
      onNotification: (method, params) => {
        notifications.push({ method, params });
      },
      onExit: () => {},
    });

    try {
      const initResult = await conn2.request({
        method: "initialize",
        params: {},
        resultSchema: z.object({ protocolVersion: z.number() }).passthrough(),
      });

      expect(initResult.protocolVersion).toBe(1);

      const sessionResult = await conn2.request({
        method: "session/new",
        params: { cwd: tempDir, mcpServers: [] },
        resultSchema: z.object({ sessionId: z.string() }).passthrough(),
        timeoutMs: 10_000,
      });

      expect(sessionResult.sessionId).toBe("conv_stream_1");

      const promptResult = await conn2.request({
        method: "session/prompt",
        params: {
          sessionId: "conv_stream_1",
          prompt: [{ type: "text", text: "ping" }],
        },
        resultSchema: z.object({ stopReason: z.string() }),
        timeoutMs: 10_000,
      });

      expect(promptResult.stopReason).toBe("end_turn");

      expect(notifications).toHaveLength(3);
      expect(notifications[0]?.params).toMatchObject({
        sessionId: "conv_stream_1",
        update: {
          sessionUpdate: "tool_call",
          kind: "execute",
          title: "echo hi",
          status: "in_progress",
        },
      });
      expect(notifications[1]?.params).toMatchObject({
        sessionId: "conv_stream_1",
        update: {
          sessionUpdate: "tool_call_update",
          kind: "execute",
          status: "completed",
        },
      });
      expect(notifications[2]?.params).toMatchObject({
        sessionId: "conv_stream_1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Echoed: ping" },
        },
      });
    } finally {
      await conn2.kill();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
