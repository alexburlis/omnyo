import { describe, expect, it, vi } from "vitest";
import { inspectRtkStatus, installRtkTool } from "./rtk-tool.js";

describe("rtk-tool", () => {
  it("falls back to ~/.local/bin/rtk and rejects unrelated rtk lacking gain", async () => {
    const runCommand = vi.fn(async ({ argv }: { argv: string[] }) => {
      if (argv[0] === "--version") {
        return { exitCode: 0, stdout: "rtk 0.9.0\n", stderr: "" };
      }

      return { exitCode: 1, stdout: "", stderr: "unknown subcommand: gain" };
    });

    const bad = await inspectRtkStatus({
      platform: "darwin",
      homeDir: "/Users/test",
      env: { PATH: "/nonexistent" },
      pathExistsExecutable: (candidate) =>
        candidate === "/Users/test/.local/bin/rtk",
      runCommand,
    });

    expect(bad).toEqual({ installed: false, version: null, binaryPath: null });

    runCommand.mockImplementation(async ({ argv }: { argv: string[] }) => {
      if (argv[0] === "--version") {
        return { exitCode: 0, stdout: "rtk 1.2.3\n", stderr: "" };
      }

      return { exitCode: 0, stdout: "0 tokens saved\n", stderr: "" };
    });

    const good = await inspectRtkStatus({
      platform: "darwin",
      homeDir: "/Users/test",
      env: { PATH: "/nonexistent" },
      pathExistsExecutable: (candidate) =>
        candidate === "/Users/test/.local/bin/rtk",
      runCommand,
    });

    expect(good).toEqual({
      installed: true,
      version: "rtk 1.2.3",
      binaryPath: "/Users/test/.local/bin/rtk",
    });
  });

  it("installs via script when brew is absent, verifies version and gain, and runs non-interactive hooks", async () => {
    let installed = false;
    const calls: string[] = [];

    const runCommand = vi.fn(async ({ command, argv }) => {
      calls.push(`${command} ${argv.join(" ")}`);

      if (command === "/bin/sh") {
        installed = true;

        return { exitCode: 0, stdout: "Installed rtk\n", stderr: "" };
      }

      if (argv[0] === "--version") {
        return { exitCode: 0, stdout: "rtk 1.4.0\n", stderr: "" };
      }

      if (argv[0] === "gain") {
        return { exitCode: 0, stdout: "stats\n", stderr: "" };
      }

      if (argv[0] === "init" && argv[1] === "-g") {
        return { exitCode: 0, stdout: "hooks configured\n", stderr: "" };
      }

      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    });

    const result = await installRtkTool(
      { configureHooks: true },
      {
        platform: "linux",
        homeDir: "/home/dev",
        env: { PATH: "/nonexistent" },
        pathExistsExecutable: (candidate) =>
          installed && candidate === "/home/dev/.local/bin/rtk",
        runCommand,
      },
    );

    expect(result).toEqual({
      installed: true,
      version: "rtk 1.4.0",
      binaryPath: "/home/dev/.local/bin/rtk",
      hooksConfigured: true,
      method: "script",
      output: "Installed rtk",
    });
    expect(calls[0]).toContain(
      'curl -fsSL -o "$tmp" -- https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh',
    );
  });
});
