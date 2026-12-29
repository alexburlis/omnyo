import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import os from "node:os";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { claudeProfileManagementRequestSchema } from "@omnyo/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanupTempDirs,
  createThreadStartCommand,
  createTurnSubmitCommand,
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
import { createClaudeProfileFixture as fixture } from "../test/command/claude-profile-fixture.js";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
} from "./command-dispatch.js";

afterEach(cleanupTempDirs);

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "native Claude account identity",
  () => {
    it("offers a worker-local Claude CLI sign-in and verifies the selected profile", async () => {
      const { add, options, profileConfig, signIn } = await fixture();
      const platform = vi.spyOn(os, "platform").mockReturnValue("linux");

      try {
        const first = await add("Work");
        const other = await add("Personal");
        const target = { profileId: first.id };

        const started = await manageClaudeProfiles(
          { action: "loginStart", ...target },
          options,
        );

        expect(started).toMatchObject({
          loginState: "idle",
          localSignInCommand: expect.stringContaining("auth login --claudeai"),
        });

        if (started.action !== "loginStart") throw new Error("Missing login");
        expect(started.localSignInCommand).toContain(profileConfig(first.id));
        expect(started.localSignInCommand).not.toContain(other.id);
        await signIn(
          profileConfig(first.id),
          "test@example.com",
          "example-org",
        );
        await expect(
          manageClaudeProfiles({ action: "status", ...target }, options),
        ).resolves.toMatchObject({ profile: { status: "ready" } });
        await expect(
          manageClaudeProfiles(
            { action: "status", profileId: other.id },
            options,
          ),
        ).resolves.toMatchObject({ profile: { status: "sign-in-required" } });
      } finally {
        platform.mockRestore();
      }
    });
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

    it("keeps profiles removable and preserves transcripts after uninstall", async () => {
      const { add, options, profileConfig } = await fixture();
      const saved = await add("Work");
      const retired = await add("Retired");
      const transcript = join(profileConfig(saved.id), "history.jsonl");
      await writeFile(transcript, '{"prompt":"keep"}\n');
      await manageClaudeProfiles(
        { action: "remove", profileId: retired.id },
        options,
      );
      await unlink(join(options.dataDir, "claude"));

      const list = () => manageClaudeProfiles({ action: "list" }, options);
      await expect(list()).resolves.toEqual({
        action: "list",
        supported: false,
        profiles: [{ ...saved, status: "unavailable", loginExpiresAt: null }],
      });
      await expect(add("New")).rejects.toThrow("unavailable");
      const remove = { action: "remove", profileId: saved.id } as const;
      await expect(manageClaudeProfiles(remove, options)).resolves.toEqual(
        remove,
      );
      await expect(list()).resolves.toEqual({
        action: "list",
        supported: false,
        profiles: [],
      });
      expect(await readFile(transcript, "utf8")).toBe('{"prompt":"keep"}\n');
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

      const result = await dispatchOnlineRpcCommand(
        {
          type: "claude-profile/manage",
          request: claudeProfileManagementRequestSchema.parse({
            action: "disable",
            profileId: original.id,
          }),
        },
        options,
      );

      if (result.action !== "disable")
        throw new Error("Unexpected disable response");
      const { disabledAt } = result;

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
      await expect(
        manageClaudeProfiles(
          { action: "status", profileId: original.id },
          options,
        ),
      ).resolves.toMatchObject({
        profile: { status: "unavailable", disabledAt },
      });

      const start = createThreadStartCommand({
        providerId: "claude-code",
        claudeProfileBinding: { profileId: original.id },
      });

      await expect(dispatchCommand(start, options)).rejects.toThrow("disabled");
      forgetClaudeProfileThread({ options, threadId: start.threadId });
      const submit = createTurnSubmitCommand();
      await expect(
        dispatchCommand(
          {
            ...submit,
            resumeContext: {
              ...submit.resumeContext,
              providerId: "claude-code",
              claudeProfileBinding: { profileId: original.id },
            },
          },
          options,
        ),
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

    it("keeps disable persisted when stopping fails and retries termination", async () => {
      const { add, existingConfig, options, runtime, signIn } = await fixture();
      await signIn(existingConfig, "person@example.com", "example-org");
      const profile = await add("Original", true);

      const start = createThreadStartCommand({
        providerId: "claude-code",
        claudeProfileBinding: { profileId: profile.id },
        workspaceContext: { workspacePath: options.dataDir },
      });

      await dispatchCommand(start, options);
      vi.spyOn(runtime, "stopThread").mockRejectedValueOnce(
        new Error("Stop failed"),
      );

      const command = {
        type: "claude-profile/manage",
        request: { action: "disable", profileId: profile.id },
      } satisfies Parameters<
        typeof dispatchOnlineRpcCommand<"claude-profile/manage">
      >[0];

      await expect(dispatchOnlineRpcCommand(command, options)).rejects.toThrow(
        "Stop failed",
      );

      const status = await manageClaudeProfiles(
        { action: "status", profileId: profile.id },
        options,
      );

      expect(status).toMatchObject({
        profile: { status: "unavailable", disabledAt: expect.any(String) },
      });
      await expect(
        dispatchCommand({ ...start, threadId: "new-chat" }, options),
      ).rejects.toThrow("disabled");
      await expect(
        dispatchOnlineRpcCommand(command, options),
      ).resolves.toMatchObject({
        action: "disable",
        profileId: profile.id,
        disabledAt: expect.any(String),
      });
      expect(runtime.hasThread(start.threadId)).toBe(false);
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

    it("allows re-signing into a separate profile while unrelated chats are active and same-profile chats are idle", async () => {
      const { add, options, profileConfig, signIn, threadControls } =
        await fixture();

      const first = await add("First");
      const second = await add("Second");
      await signIn(profileConfig(first.id), "first@example.com", "org-1");
      await signIn(profileConfig(second.id), "second@example.com", "org-2");
      await manageClaudeProfiles(
        { action: "status", profileId: first.id },
        options,
      );
      await manageClaudeProfiles(
        { action: "status", profileId: second.id },
        options,
      );

      await options.runtimeManager.ensureEnvironment({
        environmentId: "env-claude",
        workspacePath: options.dataDir,
      });

      for (const { threadId, providerId } of [
        { threadId: "codex-active", providerId: "codex" },
        { threadId: "agy-active", providerId: "acp-antigravity" },
        { threadId: "claude-unprofiled-active", providerId: "claude-code" },
      ]) {
        await withClaudeProfileUse({
          options,
          threadId,
          context: { providerId },
          work: async () => {
            threadControls.setProviderSession(threadId, {
              providerId,
              providerThreadId: `provider-${threadId}`,
            });
            threadControls.setActiveTurn(threadId, `turn-${threadId}`);
          },
        });
      }

      await withClaudeProfileUse({
        options,
        threadId: "second-active",
        context: {
          providerId: "claude-code",
          claudeProfileBinding: { profileId: second.id },
        },
        work: async () => {
          threadControls.setProviderSession("second-active", {
            providerId: "claude-code",
            providerThreadId: "provider-second-active",
          });
          threadControls.setActiveTurn("second-active", "turn-second-active");
        },
      });

      await withClaudeProfileUse({
        options,
        threadId: "first-idle",
        context: {
          providerId: "claude-code",
          claudeProfileBinding: { profileId: first.id },
        },
        work: async () => {
          threadControls.setProviderSession("first-idle", {
            providerId: "claude-code",
            providerThreadId: "provider-first-idle",
          });
        },
      });

      try {
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: first.id },
            options,
          ),
        ).resolves.toMatchObject({ action: "loginStart" });
      } finally {
        await manageClaudeProfiles(
          { action: "loginCancel", profileId: first.id },
          options,
        ).catch(() => undefined);
      }
    });

    it("blocks re-signing into a separate profile only while a chat bound to it is active, running background work, or launching", async () => {
      const { add, options, profileConfig, runtime, signIn, threadControls } =
        await fixture();

      const first = await add("First");
      await signIn(profileConfig(first.id), "first@example.com", "org-1");
      await manageClaudeProfiles(
        { action: "status", profileId: first.id },
        options,
      );

      await options.runtimeManager.ensureEnvironment({
        environmentId: "env-claude",
        workspacePath: options.dataDir,
      });

      const threadId = "first-chat";

      const expectedError =
        "Wait for this Claude account's chats to finish before signing in again.";

      await withClaudeProfileUse({
        options,
        threadId,
        context: {
          providerId: "claude-code",
          claudeProfileBinding: { profileId: first.id },
        },
        work: async () => {
          threadControls.setProviderSession(threadId, {
            providerId: "claude-code",
            providerThreadId: "provider-first-chat",
          });
          threadControls.setActiveTurn(threadId, "turn-first-chat");
        },
      });

      try {
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: first.id },
            options,
          ),
        ).rejects.toThrow(expectedError);

        threadControls.endActiveTurn(threadId);
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: first.id },
            options,
          ),
        ).resolves.toMatchObject({ action: "loginStart" });
        await manageClaudeProfiles(
          { action: "loginCancel", profileId: first.id },
          options,
        );

        vi.spyOn(runtime, "listOpenBackgroundWork").mockReturnValueOnce([
          { threadId, itemIds: ["bg-1"] },
        ]);
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: first.id },
            options,
          ),
        ).rejects.toThrow(expectedError);

        const gate = createDeferredPromise<void>();
        const entered = createDeferredPromise<void>();

        const launch = withClaudeProfileUse({
          options,
          threadId: "first-launching",
          context: {
            providerId: "claude-code",
            claudeProfileBinding: { profileId: first.id },
          },
          work: async () => {
            entered.resolve();
            await gate.promise;
          },
        });

        await entered.promise;
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: first.id },
            options,
          ),
        ).rejects.toThrow(expectedError);

        gate.resolve();
        await launch;
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: first.id },
            options,
          ),
        ).resolves.toMatchObject({ action: "loginStart" });
      } finally {
        await manageClaudeProfiles(
          { action: "loginCancel", profileId: first.id },
          options,
        ).catch(() => undefined);
      }
    });

    it("scopes existing-profile re-sign-in to unprofiled and existing-profile Claude chats", async () => {
      const {
        add,
        existingConfig,
        options,
        profileConfig,
        signIn,
        slow,
        threadControls,
      } = await fixture();

      await signIn(existingConfig, "existing@example.com", "org-existing");
      const firstExisting = await add("Existing One", true);
      const separate = await add("Separate");
      await signIn(
        profileConfig(separate.id),
        "separate@example.com",
        "org-sep",
      );
      await manageClaudeProfiles(
        { action: "status", profileId: separate.id },
        options,
      );

      await options.runtimeManager.ensureEnvironment({
        environmentId: "env-claude",
        workspacePath: options.dataDir,
      });

      const expectedError =
        "Wait for this Claude account's chats to finish before signing in again.";

      await withClaudeProfileUse({
        options,
        threadId: "codex-chat",
        context: { providerId: "codex" },
        work: async () => {
          threadControls.setProviderSession("codex-chat", {
            providerId: "codex",
            providerThreadId: "provider-codex-chat",
          });
          threadControls.setActiveTurn("codex-chat", "turn-codex");
        },
      });

      await withClaudeProfileUse({
        options,
        threadId: "separate-chat",
        context: {
          providerId: "claude-code",
          claudeProfileBinding: { profileId: separate.id },
        },
        work: async () => {
          threadControls.setProviderSession("separate-chat", {
            providerId: "claude-code",
            providerThreadId: "provider-separate-chat",
          });
          threadControls.setActiveTurn("separate-chat", "turn-separate");
        },
      });

      let secondExistingId: string | undefined;

      try {
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: firstExisting.id },
            options,
          ),
        ).resolves.toMatchObject({ action: "loginStart" });
        await manageClaudeProfiles(
          { action: "loginCancel", profileId: firstExisting.id },
          options,
        );

        await withClaudeProfileUse({
          options,
          threadId: "unprofiled-active",
          context: { providerId: "claude-code" },
          work: async () => {
            threadControls.setProviderSession("unprofiled-active", {
              providerId: "claude-code",
              providerThreadId: "provider-unprofiled-active",
            });
            threadControls.setActiveTurn("unprofiled-active", "turn-unprof");
          },
        });

        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: firstExisting.id },
            options,
          ),
        ).rejects.toThrow(expectedError);

        threadControls.endActiveTurn("unprofiled-active");

        const gate = createDeferredPromise<void>();
        const entered = createDeferredPromise<void>();

        const launch = withClaudeProfileUse({
          options,
          threadId: "unprofiled-launching",
          context: { providerId: "claude-code" },
          work: async () => {
            entered.resolve();
            await gate.promise;
          },
        });

        await entered.promise;
        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: firstExisting.id },
            options,
          ),
        ).rejects.toThrow(expectedError);
        gate.resolve();
        await launch;

        await withClaudeProfileUse({
          options,
          threadId: "prior-existing-chat",
          context: {
            providerId: "claude-code",
            claudeProfileBinding: { profileId: firstExisting.id },
          },
          work: async () => {
            threadControls.setProviderSession("prior-existing-chat", {
              providerId: "claude-code",
              providerThreadId: "provider-prior-existing-chat",
            });
            threadControls.setActiveTurn("prior-existing-chat", "turn-prior");
          },
        });

        await manageClaudeProfiles(
          { action: "remove", profileId: firstExisting.id },
          options,
        );
        const secondExisting = await add("Existing Two", true);
        secondExistingId = secondExisting.id;

        await expect(
          manageClaudeProfiles(
            { action: "loginStart", profileId: secondExisting.id },
            options,
          ),
        ).rejects.toThrow(expectedError);

        threadControls.endActiveTurn("prior-existing-chat");

        await slow("auth", true);

        const started = await manageClaudeProfiles(
          { action: "loginStart", profileId: secondExisting.id },
          options,
        );

        expect(started).toMatchObject({ loginState: "running" });

        await expect(
          withClaudeProfileUse({
            options,
            threadId: "unprofiled-blocked",
            context: { providerId: "claude-code" },
            work: async () => {
              throw new Error("Should not admit unprofiled Claude chat");
            },
          }),
        ).rejects.toThrow(
          "Finish signing in to the selected Claude account and try again.",
        );

        await expect(
          withClaudeProfileUse({
            options,
            threadId: "codex-allowed",
            context: { providerId: "codex" },
            work: async () => "ok",
          }),
        ).resolves.toBe("ok");
      } finally {
        await slow("auth", false).catch(() => undefined);
        await manageClaudeProfiles(
          { action: "loginCancel", profileId: firstExisting.id },
          options,
        ).catch(() => undefined);

        if (secondExistingId !== undefined)
          await manageClaudeProfiles(
            { action: "loginCancel", profileId: secondExistingId },
            options,
          ).catch(() => undefined);
      }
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
