import type { PluginCliRegistration } from "@omnyo/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import { registerAutomationCli } from "./cli.js";
import type { AutomationService } from "./service.js";

const chat = {
  callerSurface: "agent" as const,
  projectId: "proj_test",
  threadId: "thr_source",
};

const args = [
  "request-approval",
  "automation_test",
  "--project",
  chat.projectId,
  "--machine",
  "host_target",
];

function register(service: Partial<AutomationService>) {
  let cli: PluginCliRegistration | undefined;
  registerAutomationCli({
    api: {
      sdk: {} as never,
      cli: {
        register: (registration) => {
          cli = registration;
        },
      },
    },
    service: service as AutomationService,
  });

  if (!cli) throw new Error("Missing automation CLI");

  return cli;
}

describe("automation request-approval", () => {
  it("requests review in the originating chat and limits the receipt to ID and state", async () => {
    const requestApproval = vi.fn(async () => ({
      id: "request_test",
      state: "pending" as const,
      script: "private script",
      env: { KEY: "private value" },
    }));

    const cli = register({ requestApproval });
    const result = await cli.run([...args, "--json"], chat);

    expect(result.exitCode).toBe(0);
    expect(requestApproval).toHaveBeenCalledExactlyOnceWith({
      automationId: "automation_test",
      projectId: chat.projectId,
      threadId: chat.threadId,
      hostId: "host_target",
    });
    expect(JSON.parse(result.stdout ?? "")).toEqual({
      id: "request_test",
      state: "pending",
    });
    const text = await cli.run(args, chat);
    expect(text.stdout).toContain("request_test");
    expect(text.stdout).toContain("pending");
    expect(text.stdout).not.toContain("private");
  });

  it("requires the current chat, matching explicit project and exact machine option", async () => {
    const requestApproval = vi.fn();
    const cli = register({ requestApproval });

    for (const context of [
      {},
      { projectId: chat.projectId },
      { threadId: chat.threadId },
      { ...chat, projectId: "proj_other" },
    ]) {
      expect((await cli.run(args, context)).exitCode).toBe(1);
    }

    for (const invalid of [
      ["request-approval", "automation_test", "--machine", "host_target"],
      args.slice(0, -2),
      [...args.slice(0, -1), "  "],
      [...args, "--thread", "thr_other"],
      [...args, "--yes"],
      ["approve", ...args.slice(1)],
    ]) {
      expect((await cli.run(invalid, chat)).exitCode).toBe(1);
    }

    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("reports an unavailable approval service without resuming or running", async () => {
    const resume = vi.fn();
    const run = vi.fn();
    const cli = register({ resume, run });
    const result = await cli.run([...args, "--json"], chat);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("approval_unavailable");
    expect(resume).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});
