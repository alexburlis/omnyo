import { describe, expect, it } from "vitest";
import {
  runShellCommandOnce,
  sendShellCommand,
  subscribeToShellCommands,
  type ShellCommand,
} from "./shell-commands";

describe("shell command bus", () => {
  it("delivers a command to the live WebView", () => {
    const seen: ShellCommand[] = [];

    const unsubscribe = subscribeToShellCommands((command) =>
      seen.push(command),
    );

    expect(sendShellCommand({ kind: "reload" })).toBe(true);
    expect(seen).toEqual([{ kind: "reload" }]);
    unsubscribe();
  });

  it("reports that nothing received it when no WebView is mounted", () => {
    expect(sendShellCommand({ kind: "clear-website-data" })).toBe(false);
  });

  it("stops delivering after unsubscribe", () => {
    const seen: ShellCommand[] = [];
    subscribeToShellCommands((command) => seen.push(command))();
    expect(sendShellCommand({ kind: "reload" })).toBe(false);
    expect(seen).toHaveLength(0);
  });

  it("runs app-wide work once per command across every mounted WebView", async () => {
    let runs = 0;
    const settled: string[] = [];

    const unsubscribers = ["chats", "inbox"].map((tab) =>
      subscribeToShellCommands((command) => {
        void runShellCommandOnce(command, async () => {
          runs += 1;
        }).then(() => settled.push(tab));
      }),
    );

    sendShellCommand({ kind: "clear-website-data" });
    sendShellCommand({ kind: "clear-website-data" });
    await Promise.resolve();
    await Promise.resolve();

    expect(runs).toBe(2);
    expect(settled).toEqual(["chats", "inbox", "chats", "inbox"]);

    for (const unsubscribe of unsubscribers) unsubscribe();
  });
});
