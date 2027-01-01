import { describe, expect, it, vi } from "vitest";
import {
  setupCommandOutputTestEnvironment,
  collectLogLines,
  runCommand,
} from "../helpers/command-output-harness.js";
import { registerGuideCommand } from "../../commands/guide.js";

describe("omnyo guide command output", () => {
  setupCommandOutputTestEnvironment();

  it("omnyo guide unknown chapter lists available chapters", async () => {
    await expect(
      runCommand(["guide", "missing"], registerGuideCommand),
    ).rejects.toThrow("process.exit:1");

    const errorOutput = collectLogLines(vi.mocked(console.error)).join("\n");
    expect(errorOutput).toContain("Unknown guide chapter 'missing'");
    expect(errorOutput).toContain(
      "Available: threads, environments, agent-configuration, providers, projects, machines, terminals, browser, customization, plugins, automations, json.",
    );
  });

  it("omnyo guide accepts the singular and synonym names agents guess", async () => {
    await runCommand(["guide", "thread", "--json"], registerGuideCommand);
    await runCommand(["guide", "host", "--json"], registerGuideCommand);

    const chapters = collectLogLines(vi.mocked(console.log)).map(
      (line) => JSON.parse(line).chapter,
    );

    expect(chapters).toEqual(["threads", "machines"]);
  });

  it("omnyo guide commands <group> lists each command once with its options and aliases", async () => {
    await runCommand(["guide", "commands", "terminal"], registerGuideCommand);

    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(output).toContain(
      "omnyo terminal output|read <terminalId>  [--since-seq <n>] [--cursor] [--tail-bytes <n>] [--limit-chunks <n>] [--json]\n    Print terminal output from daemon scrollback",
    );
    expect(output).not.toContain("omnyo thread ");
  }, 30_000);

  it("omnyo guide commands <group> lists a group command that runs itself before its subcommands", async () => {
    await runCommand(["guide", "commands", "wait"], registerGuideCommand);

    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(output).toMatch(
      /^omnyo wait \[threadId\] {2}\[--self\] \[--key <key>\] \[--for <text>\]/,
    );
    expect(output).toContain(
      "omnyo wait rearm <waitId> [threadId]  [--self] [--json]\n",
    );
  }, 30_000);

  it("omnyo guide commands without a group leaves options out and says how to get them", async () => {
    await runCommand(["guide", "commands"], registerGuideCommand);

    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(output).toContain("omnyo thread tell|message|send <id> [message]\n");
    expect(output).toContain("omnyo guide commands <group>");
  }, 30_000);

  it("omnyo guide commands rejects a group that does not exist", async () => {
    await expect(
      runCommand(["guide", "commands", "nope"], registerGuideCommand),
    ).rejects.toThrow("process.exit:1");

    const errorOutput = collectLogLines(vi.mocked(console.error)).join("\n");
    expect(errorOutput).toContain("Unknown command group 'nope'.");
    expect(errorOutput).toContain(
      "Command groups: question, callback, inbox, wait, browser, status",
    );
  }, 30_000);

  it("shows where session instructions come from in the agent configuration guide", async () => {
    await runCommand(["guide", "agent-configuration"], registerGuideCommand);

    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(output).toContain("Custom Instructions");
    expect(output).toContain("<dataDir>/AGENTS.md");
    expect(output).toContain("<workspace>/.omnyo/AGENTS.md");
    expect(output).toContain("provider-native instruction files");
  });

  it("omnyo guide terminals renders the terminals chapter", async () => {
    await runCommand(["guide", "terminals"], registerGuideCommand);

    expect(collectLogLines(vi.mocked(console.log)).join("\n")).toContain(
      "omnyo terminal list --thread <thread-id>",
    );
  });
});
