import fs from "node:fs/promises";
import path from "node:path";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupTempDirs,
  createFakeRuntime,
  createFakeWorkspace,
  makeDispatchOptions,
  makeTempDir,
} from "../test/command/dispatch-helpers.js";
import {
  isSupportedClaudeCodeVersion,
  disableClaudeProfile,
  forgetClaudeProfileThread,
  manageClaudeProfiles,
  setClaudeCheckTimeoutForTests,
  withClaudeProfileEnvironment,
  withClaudeProfileUse,
} from "./claude-profiles.js";
import { RuntimeManager } from "./runtime-manager.js";

afterEach(cleanupTempDirs);

async function fixture(optionsInput?: {
  versionOutput?: string;
  extraShellEnv?: Record<string, string>;
}) {
  const dataDir = await makeTempDir("omnyo-native-claude-profiles-");
  const executable = path.join(dataDir, "claude");
  const versionOutput = optionsInput?.versionOutput ?? "2.1.331 (Claude Code)";
  await fs.writeFile(
    executable,
    `#!${process.execPath}
const slowMarker = require("node:path").join(
  require("node:path").dirname(process.argv[1]),
  process.argv[2] === "--version" ? "slow-version" : "slow-auth",
);
if (require("node:fs").existsSync(slowMarker)) {
  setTimeout(() => {}, 10_000);
} else if (process.argv[2] === "--version") {
  console.log(${JSON.stringify(versionOutput)});
} else {
  const fs = require("node:fs");
  const path = require("node:path");
  const configDirectory = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude");
  const file = path.join(configDirectory, "test-account.json");
  console.log(JSON.stringify({
    authMethod: "claude.ai",
    apiProvider: "firstParty",
    configDirectory,
    loggedIn: fs.existsSync(file),
    ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}),
  }));
}
`,
    { mode: 0o700 },
  );

  const { runtime, state: runtimeState, threadControls } = createFakeRuntime();

  const runtimeManager = new RuntimeManager({
    createRuntime: () => runtime,
    provisionWorkspace: async () => createFakeWorkspace(dataDir).workspace,
    shellEnv: {
      ...Object.fromEntries(Object.keys(process.env).map((key) => [key, ""])),
      HOME: dataDir,
      OMNYO_CLAUDE_CODE_EXECUTABLE: executable,
      ...optionsInput?.extraShellEnv,
    },
  });

  const options = makeDispatchOptions({ dataDir, runtimeManager });

  const add = async (label: string, adoptExisting?: true) => {
    const result = await manageClaudeProfiles(
      { action: "add", label, adoptExisting },
      options,
    );

    if (result.action !== "add") throw new Error("Expected a Claude profile");

    return result.profile;
  };

  const signIn = async (directory: string, email: string, orgId: string) => {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await fs.writeFile(
      path.join(directory, "test-account.json"),
      JSON.stringify({ email, orgId }),
      { mode: 0o600 },
    );
  };

  const slow = (check: "version" | "auth", enabled: boolean) =>
    enabled
      ? fs.writeFile(path.join(dataDir, `slow-${check}`), "")
      : fs.rm(path.join(dataDir, `slow-${check}`));

  return {
    add,
    options,
    runtime,
    runtimeState,
    threadControls,
    slow,
    profileConfig: (profileId: string) =>
      path.join(dataDir, "native-claude-profiles", profileId, "claude"),
    existingConfig: path.join(dataDir, ".claude"),
    signIn,
  };
}

describe.skipIf(process.platform !== "darwin")(
  "native Claude account identity",
  () => {
    it("accepts only one of two concurrent sign-ins for the same account", async () => {
      const { add, options, profileConfig, signIn } = await fixture();
      const first = await add("First");
      const second = await add("Second");
      await Promise.all([
        signIn(profileConfig(first.id), "person@example.com", "example-org"),
        signIn(profileConfig(second.id), "PERSON@example.com", "example-org"),
      ]);

      const getStatuses = () =>
        Promise.all(
          [first, second].map(({ id }) =>
            manageClaudeProfiles({ action: "status", profileId: id }, options),
          ),
        );

      const result = await getStatuses();
      expect(
        result
          .map((row) =>
            row.action === "status" ? row.profile.status : row.action,
          )
          .sort(),
      ).toEqual(["duplicate-account", "ready"]);

      const rejected = result.find(
        (row) =>
          row.action === "status" && row.profile.status === "duplicate-account",
      );

      if (rejected?.action !== "status")
        throw new Error("Expected a duplicate");

      await signIn(
        profileConfig(rejected.profile.id),
        "other@example.com",
        "other-org",
      );
      expect(await getStatuses()).toMatchObject([
        { profile: { status: "ready" } },
        { profile: { status: "ready" } },
      ]);
    });

    it("refuses to adopt the same account again without adding a profile", async () => {
      const { add, existingConfig, options, signIn } = await fixture();
      await signIn(existingConfig, "person@example.com", "example-org");
      const original = await add("Original", true);

      await expect(add("Duplicate", true)).rejects.toThrow("already added");
      expect(await manageClaudeProfiles({ action: "list" }, options)).toEqual({
        action: "list",
        supported: true,
        profiles: [original],
      });
    });

    it("removes the account from new selections and keeps existing chat bindings usable", async () => {
      const { add, existingConfig, options, signIn } = await fixture();
      await signIn(existingConfig, "person@example.com", "example-org");
      const original = await add("Original", true);
      const target = { profileId: original.id };

      const remove = () =>
        manageClaudeProfiles({ action: "remove", ...target }, options);

      await expect(remove()).resolves.toEqual({ action: "remove", ...target });
      await expect(remove()).resolves.toEqual({ action: "remove", ...target });
      await expect(
        manageClaudeProfiles({ action: "list" }, options),
      ).resolves.toMatchObject({ profiles: [] });
      await expect(
        manageClaudeProfiles({ action: "status", ...target }, options),
      ).resolves.toMatchObject({ profile: { status: "removed" } });

      const binding = {
        options,
        context: {
          providerId: "claude-code",
          claudeProfileBinding: target,
          contributedEnv: [],
        },
      };

      await expect(withClaudeProfileEnvironment(binding)).rejects.toThrow(
        "removed",
      );
      await expect(
        withClaudeProfileEnvironment({ ...binding, allowRemoved: true }),
      ).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "ANTHROPIC_CONFIG_DIR" }),
        ]),
      );
      expect(await add("Add again", true)).toMatchObject({ status: "ready" });
    });

    it("disables a retired profile without letting allowRemoved resume it", async () => {
      const { add, existingConfig, options, signIn } = await fixture();
      await signIn(existingConfig, "person@example.com", "example-org");
      const original = await add("Original", true);
      await manageClaudeProfiles(
        { action: "remove", profileId: original.id },
        options,
      );

      const { disabledAt } = await manageClaudeProfiles(
        { action: "disable", profileId: original.id },
        options,
      );

      expect(disabledAt).toEqual(expect.any(String));

      await expect(
        disableClaudeProfile({ profileId: original.id, options }),
      ).resolves.toBe(disabledAt);

      await expect(
        withClaudeProfileEnvironment({
          options,
          allowRemoved: true,
          context: {
            providerId: "claude-code",
            claudeProfileBinding: { profileId: original.id },
            contributedEnv: [],
          },
        }),
      ).rejects.toThrow("disabled");
      await expect(
        withClaudeProfileUse({
          options,
          threadId: "new-chat",
          context: { claudeProfileBinding: { profileId: original.id } },
          work: async () => {
            throw new Error("Disabled profile was admitted");
          },
        }),
      ).rejects.toThrow("disabled");
    });

    it("stops bound chats immediately and catches a launch already in flight", async () => {
      const { add, options, runtime, threadControls } = await fixture();
      const profile = await add("Revoked");
      const other = await add("Unrelated");
      await options.runtimeManager.ensureEnvironment({
        environmentId: "env-claude",
        workspacePath: options.dataDir,
      });

      for (const { threadId, profileId } of [
        { threadId: "active-chat", profileId: profile.id },
        { threadId: "unrelated-chat", profileId: other.id },
      ]) {
        await withClaudeProfileUse({
          options,
          threadId,
          context: { claudeProfileBinding: { profileId } },
          work: async () => {
            threadControls.setProviderSession(threadId, {
              providerId: "claude-code",
              providerThreadId: `provider-${threadId}`,
            });
          },
        });
      }

      const launchGate = createDeferredPromise<void>();
      const admitted = createDeferredPromise<void>();

      const launch = withClaudeProfileUse({
        options,
        threadId: "late-chat",
        context: { claudeProfileBinding: { profileId: profile.id } },
        work: async () => {
          admitted.resolve();
          await launchGate.promise;
          threadControls.setProviderSession("late-chat", {
            providerId: "claude-code",
            providerThreadId: "provider-late-chat",
          });
        },
      });

      await admitted.promise;
      await disableClaudeProfile({ profileId: profile.id, options });
      expect(runtime.hasThread("active-chat")).toBe(false);
      expect(runtime.hasThread("unrelated-chat")).toBe(true);

      launchGate.resolve();
      await expect(launch).rejects.toThrow("disabled");
      expect(runtime.hasThread("late-chat")).toBe(false);
      expect(runtime.hasThread("unrelated-chat")).toBe(true);

      for (const context of [
        {},
        { claudeProfileBinding: { profileId: other.id } },
      ]) {
        await expect(
          withClaudeProfileUse({
            options,
            threadId: "active-chat",
            context,
            work: async () => {
              throw new Error("Changed profile binding was admitted");
            },
          }),
        ).rejects.toThrow("binding");
      }
    });

    it("rechecks late launches that settle while the first stop is flushing", async () => {
      const { add, options, runtime, threadControls } = await fixture();
      const profile = await add("Revoked");
      await options.runtimeManager.ensureEnvironment({
        environmentId: "env-claude",
        workspacePath: options.dataDir,
      });

      const launchGate = createDeferredPromise<void>();
      const admitted = createDeferredPromise<void>();
      const flushing = createDeferredPromise<void>();
      const flushGate = createDeferredPromise<void>();
      let firstFlush = true;
      options.eventSink = {
        ...options.eventSink,
        flush: async () => {
          if (!firstFlush) return;
          firstFlush = false;
          flushing.resolve();
          await flushGate.promise;
        },
      };

      const launch = withClaudeProfileUse({
        options,
        threadId: "late-chat",
        context: { claudeProfileBinding: { profileId: profile.id } },
        work: async () => {
          admitted.resolve();
          await launchGate.promise;
          threadControls.setProviderSession("late-chat", {
            providerId: "claude-code",
            providerThreadId: "provider-late-chat",
          });
        },
      });

      await admitted.promise;

      const disabling = disableClaudeProfile({
        profileId: profile.id,
        options,
      });

      await flushing.promise;
      launchGate.resolve();
      flushGate.resolve();
      await disabling;
      await expect(launch).rejects.toThrow("disabled");
      expect(runtime.hasThread("late-chat")).toBe(false);
    });

    it("reserves the binding before competing starts and releases failed reservations", async () => {
      const { add, options } = await fixture();
      const first = await add("First");
      const second = await add("Second");
      const gate = createDeferredPromise<void>();
      const admitted = createDeferredPromise<void>();

      const use = withClaudeProfileUse({
        options,
        threadId: "competing-chat",
        context: { claudeProfileBinding: { profileId: first.id } },
        work: async () => {
          admitted.resolve();
          await gate.promise;
          throw new Error("Construction failed");
        },
      });

      for (const context of [
        {},
        { claudeProfileBinding: { profileId: second.id } },
      ]) {
        await expect(
          withClaudeProfileUse({
            options,
            threadId: "competing-chat",
            context,
            work: async () => {
              throw new Error("Competing start was admitted");
            },
          }),
        ).rejects.toThrow("binding");
      }

      await admitted.promise;
      gate.resolve();
      await expect(use).rejects.toThrow("Construction failed");
      await expect(
        withClaudeProfileUse({
          options,
          threadId: "competing-chat",
          context: { claudeProfileBinding: { profileId: second.id } },
          work: async () => "new session",
        }),
      ).resolves.toBe("new session");

      forgetClaudeProfileThread({ options, threadId: "competing-chat" });
      await expect(
        withClaudeProfileUse({
          options,
          threadId: "competing-chat",
          context: {},
          work: async () => "no retained binding",
        }),
      ).resolves.toBe("no retained binding");
    });

    it("reports a slow sign-in check as timed out, not unavailable, and checks again", async () => {
      const { add, options, profileConfig, signIn, slow } = await fixture();
      const original = await add("Original");
      await signIn(profileConfig(original.id), "person@example.com", "org");
      const restore = setClaudeCheckTimeoutForTests(500);

      try {
        await slow("auth", true);
        await expect(
          manageClaudeProfiles({ action: "list" }, options),
        ).resolves.toMatchObject({
          supported: true,
          profiles: [{ id: original.id, status: "check-timed-out" }],
        });
        await expect(
          withClaudeProfileEnvironment({
            options,
            context: {
              providerId: "claude-code",
              claudeProfileBinding: { profileId: original.id },
              contributedEnv: [],
            },
          }),
        ).rejects.toThrow("took too long");

        await slow("auth", false);
        await expect(
          manageClaudeProfiles({ action: "list" }, options),
        ).resolves.toMatchObject({
          profiles: [{ id: original.id, status: "ready" }],
        });
      } finally {
        restore();
      }
    });

    it("does not keep native accounts switched off after a slow version check", async () => {
      const { options, slow } = await fixture();
      const restore = setClaudeCheckTimeoutForTests(500);

      try {
        await slow("version", true);
        await expect(
          manageClaudeProfiles({ action: "list" }, options),
        ).rejects.toThrow("took too long");

        await slow("version", false);
        await expect(
          manageClaudeProfiles({ action: "list" }, options),
        ).resolves.toMatchObject({ supported: true });
      } finally {
        restore();
      }
    });

    it.each([
      ["2.1.331 (Claude Code)", true],
      ["2.1.332 (Claude Code)", true],
      ["2.2.0 (Claude Code)", true],
      ["2.1.330 (Claude Code)", false],
      ["2.0.999 (Claude Code)", false],
      ["3.0.0 (Claude Code)", false],
      ["malformed output", false],
    ])(
      "evaluates native support for version %s as %s",
      async (versionOutput, expectedSupported) => {
        const { options } = await fixture({ versionOutput });

        await expect(
          manageClaudeProfiles({ action: "list" }, options),
        ).resolves.toMatchObject({ supported: expectedSupported });
      },
    );

    it("supports OMNYO_CLAUDE_PROFILES_ALLOW_UNVERIFIED_VERSION=1 override", async () => {
      const { options } = await fixture({
        versionOutput: "3.0.0 (Claude Code)",
        extraShellEnv: { OMNYO_CLAUDE_PROFILES_ALLOW_UNVERIFIED_VERSION: "1" },
      });

      await expect(
        manageClaudeProfiles({ action: "list" }, options),
      ).resolves.toMatchObject({ supported: true });
    });
  },
);

describe("isSupportedClaudeCodeVersion", () => {
  it("accepts 2.x releases at or above 2.1.331 and rejects older, next-major, or malformed output", () => {
    expect(isSupportedClaudeCodeVersion("2.1.331 (Claude Code)\n")).toBe(true);
    expect(isSupportedClaudeCodeVersion("2.1.332 (Claude Code)")).toBe(true);
    expect(isSupportedClaudeCodeVersion("2.2.0 (Claude Code)")).toBe(true);
    expect(isSupportedClaudeCodeVersion("2.1.332-beta.1 (Claude Code)")).toBe(
      true,
    );
    expect(isSupportedClaudeCodeVersion("2.1.331-beta.1 (Claude Code)")).toBe(
      false,
    );
    expect(isSupportedClaudeCodeVersion("2.1.330 (Claude Code)")).toBe(false);
    expect(isSupportedClaudeCodeVersion("2.0.400 (Claude Code)")).toBe(false);
    expect(isSupportedClaudeCodeVersion("1.9.999 (Claude Code)")).toBe(false);
    expect(isSupportedClaudeCodeVersion("3.0.0 (Claude Code)")).toBe(false);
    expect(isSupportedClaudeCodeVersion("not a version")).toBe(false);
    expect(
      isSupportedClaudeCodeVersion("3.0.0 (Claude Code)", {
        allowUnverified: true,
      }),
    ).toBe(true);
    expect(isSupportedClaudeCodeVersion("   ", { allowUnverified: true })).toBe(
      false,
    );
  });
});
