import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted<{
  tags: string | null;
  channel: string;
  doctorOutput: string | null;
  compatibilityOnly: boolean;
  executablePath: string | null;
  version: string | null;
  commandCalls: Array<{
    args: string[];
    options?: { env?: NodeJS.ProcessEnv };
  }>;
}>(() => ({
  tags: "",
  channel: "latest",
  doctorOutput: null,
  compatibilityOnly: false,
  executablePath: "/test/claude",
  version: "2.1.274 (Claude Code)",
  commandCalls: [],
}));

vi.mock("@omnyo/plugin-sdk/provider-bridge", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@omnyo/plugin-sdk/provider-bridge")
  >()),
  experimental_resolveExecutablePath: async () => state.executablePath,
  experimental_probeNpmGlobalPackage: async () => {
    if (state.compatibilityOnly)
      throw new Error("Update discovery ran during compatibility validation");

    return { npmBin: null, npmGlobalPackageVersion: null };
  },
  experimental_commandOutput: async (
    _command: string,
    args: string[],
    options?: { env?: NodeJS.ProcessEnv },
  ) => {
    state.commandCalls.push({ args, options });

    if (state.compatibilityOnly && args[0] !== "--version")
      throw new Error("Update discovery ran during compatibility validation");

    if (args[0] === "view") return state.tags;

    if (args[0] === "--version") return state.version;

    if (args[0] === "doctor") {
      return (
        state.doctorOutput ??
        `Running: native\nAuto-update channel: ${state.channel}`
      );
    }

    throw new Error(`Unexpected command arguments: ${args.join(" ")}`);
  },
}));

import {
  getClaudeProviderInstallationRun,
  getClaudeProviderInstallationStatus,
} from "./provider-maintenance.js";

const tags = { stable: "2.1.274", latest: "2.1.283", next: "2.1.283" };

describe("Claude Code installation status", () => {
  beforeEach(() => {
    vi.stubEnv("OMNYO_CLAUDE_CODE_EXECUTABLE", undefined);
    vi.spyOn(fs, "access").mockRejectedValue(new Error("Missing CLI"));
    state.doctorOutput = null;
    state.commandCalls = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    state.executablePath = "/test/claude";
    state.version = "2.1.274 (Claude Code)";
  });

  it("offers a verified install when no executable or version is available", async () => {
    state.executablePath = null;
    state.version = null;

    expect(await getClaudeProviderInstallationStatus()).toMatchObject({
      installed: false,
      installAction: { kind: "install" },
    });
    expect(await getClaudeProviderInstallationRun("install")).toMatchObject({
      available: true,
      verification: { kind: "installed" },
    });
  });

  it.each([
    "C:\\Users\\pc\\.local\\bin\\claude.exe",
    "C:\\Users\\Test User\\.local\\bin\\claude.exe",
    "/test/claude",
    null,
  ])("updates the detected executable at %s", async (executablePath) => {
    state.tags = JSON.stringify(tags);
    state.channel = "latest";
    state.executablePath = executablePath;

    const run = await getClaudeProviderInstallationRun("update");

    expect(run).toMatchObject({
      available: true,
      command: {
        command: executablePath ?? "claude",
        args: ["update"],
        displayCommand: "claude update",
      },
    });
  });

  it("checks the local installation without npm or doctor probes", async () => {
    state.compatibilityOnly = true;

    try {
      const status = await getClaudeProviderInstallationStatus(false);
      expect(status).toMatchObject({
        installed: true,
        currentVersion: "2.1.274",
        versionUnsupported: false,
        latestVersion: null,
      });
    } finally {
      state.compatibilityOnly = false;
    }
  });

  it.each([
    ["npm 11", JSON.stringify(tags), "latest", "2.1.283", true],
    ["npm 12", JSON.stringify([tags]), "latest", "2.1.283", true],
    ["npm 11", JSON.stringify(tags), "stable", "2.1.274", false],
    ["npm 12", JSON.stringify([tags]), "stable", "2.1.274", false],
    [
      "npm 12 without stable",
      '[{"latest":"2.1.283"}]',
      "stable",
      "2.1.283",
      true,
    ],
  ])(
    "reads %s dist-tags (case %#)",
    async (_npm, output, channel, latestVersion, needsUpdate) => {
      state.tags = output;
      state.channel = channel;

      const status = await getClaudeProviderInstallationStatus();

      expect(status.latestVersion).toBe(latestVersion);
      expect(status.needsUpdate).toBe(needsUpdate);
      expect(status.installAction?.kind ?? null).toBe(
        needsUpdate ? "update" : null,
      );
    },
  );

  it.each([
    ["multiple packages", JSON.stringify([tags, tags])],
    ["empty array", "[]"],
    ["invalid JSON", "{"],
    ["missing latest", '[{"stable":"2.1.274"}]'],
  ])("reports an unknown version for %s", async (_name, output) => {
    state.tags = output;
    state.channel = "latest";

    const status = await getClaudeProviderInstallationStatus();

    expect(status.latestVersion).toBeNull();
    expect(status.needsUpdate).toBe(false);
    expect(status.installAction).toBeNull();
  });

  it("disables background auto-updates during probes and parses ANSI doctor output", async () => {
    state.tags = JSON.stringify(tags);
    state.doctorOutput =
      "\u001b[32mConfig install method:\u001b[0m native\n\u001b[1mAuto-update channel:\u001b[0m latest (default)";

    const status = await getClaudeProviderInstallationStatus();

    expect(status.latestVersion).toBe("2.1.283");
    expect(status.needsUpdate).toBe(true);
    expect(status.installAction?.kind).toBe("update");
    expect(
      state.commandCalls.find((call) => call.args[0] === "--version")?.options
        ?.env,
    ).toEqual({ DISABLE_AUTOUPDATER: "1" });
    expect(
      state.commandCalls.find((call) => call.args[0] === "doctor")?.options
        ?.env,
    ).toEqual({ DISABLE_AUTOUPDATER: "1" });
  });

  it("falls back to native release channels when npm view returns null", async () => {
    state.tags = null;
    state.channel = "latest";

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);

        return new Response(
          url.endsWith("/latest") ? "2.1.300\n" : "2.1.290\n",
          { status: 200 },
        );
      });

    const status = await getClaudeProviderInstallationStatus();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(status.latestVersion).toBe("2.1.300");
    expect(status.needsUpdate).toBe(true);
    expect(status.installAction?.kind).toBe("update");
  });
});
