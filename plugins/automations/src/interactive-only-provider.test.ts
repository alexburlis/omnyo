import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";
import { AutomationEnvStore } from "./env-secrets.js";
import { resolvePermissionMode } from "./provider-permissions.js";
import plugin from "./server.js";
import { createAutomationService } from "./service.js";

const PROJECT_ID = "proj_test";

async function createHost(getThreadProviderId: () => string = () => "codex") {
  const sendMock = vi.fn(async () => ({ ok: true }));

  const spawnMock = vi.fn(async () => {
    throw new Error("unexpected spawn");
  });

  const host = createFakePluginHost({
    pluginId: "automations",
    sdk: {
      system: { config: async () => ({ primaryHostId: "host_fake" }) },
      projects: {
        async get({ projectId }) {
          return {
            id: projectId,
            kind: "standard" as const,
            name: "Test Project",
            gitRemoteUrl: null,
            createdAt: 1,
            updatedAt: 1,
            deletedAt: null,
            sources: [
              {
                id: `psrc_${projectId}`,
                projectId,
                type: "local_path" as const,
                hostId: "host_fake",
                path: "/test/project",
                isDefault: true,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          };
        },
        async list() {
          return [{ id: PROJECT_ID, name: "Test Project", deletedAt: null }];
        },
      },
      providers: {
        async list() {
          return [
            {
              id: "codex",
              available: true,
              capabilities: {
                permissionModes: ["accept-edits", "auto", "full"],
              },
            },
            {
              id: "acp-antigravity",
              available: true,
              capabilities: {
                interactiveOnly: true,
                permissionModes: ["accept-edits", "auto", "full"],
              },
            },
          ] as never;
        },
      },
      threads: {
        async get({ threadId }) {
          return {
            id: threadId,
            providerId: getThreadProviderId(),
            status: "idle",
            archivedAt: null,
            deletedAt: null,
          };
        },
        send: sendMock,
        spawn: spawnMock,
      },
    },
  });

  await plugin(host.api as unknown as Parameters<typeof plugin>[0]);

  return { host, sendMock, spawnMock };
}

function createService(host: Awaited<ReturnType<typeof createHost>>["host"]) {
  return createAutomationService({
    api: host.api as never,
    db: host.api.storage.database(),
    env: new AutomationEnvStore(host.api.experimental_secrets),
    pluginDataDir: "/tmp/omnyo-automations-interactive-only-test",
  });
}

describe("interactive-only providers in automations", () => {
  it("rejects interactiveOnly providers in resolvePermissionMode and create/update", async () => {
    const { host } = await createHost();
    const service = createService(host);

    await expect(
      resolvePermissionMode(host.api as never, "acp-antigravity", "auto", {}),
    ).rejects.toThrow(/interactive-only/u);

    await expect(
      resolvePermissionMode(host.api as never, "codex", "auto", {}),
    ).resolves.toBe("auto");

    await expect(
      service.create({
        projectId: PROJECT_ID,
        name: "Blocked automation",
        enabled: true,
        trigger: { triggerType: "once", runAt: Date.now() + 60_000 },
        execution: {
          mode: "agent",
          providerId: "acp-antigravity",
          model: "gemini-pro",
          reasoningLevel: "high",
          permissionMode: "auto",
          prompt: "run periodically",
          environment: { type: "project-default" },
        },
        origin: "human",
      }),
    ).rejects.toThrow(/interactive-only/u);

    const created = await service.create({
      projectId: PROJECT_ID,
      name: "Allowed codex automation",
      enabled: true,
      trigger: { triggerType: "once", runAt: Date.now() + 60_000 },
      execution: {
        mode: "agent",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
        permissionMode: "auto",
        prompt: "run periodically",
        environment: { type: "project-default" },
      },
      origin: "human",
    });

    await expect(
      service.update({
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: {
          providerId: "acp-antigravity",
        },
      }),
    ).rejects.toThrow(/interactive-only/u);

    await host.harness.dispose();
  });

  it("rejects targeting or reusing an interactive-only target thread", async () => {
    let threadProviderId = "acp-antigravity";

    const { host, sendMock } = await createHost(() => threadProviderId);
    const service = createService(host);

    await expect(
      service.create({
        projectId: PROJECT_ID,
        name: "Target AGY thread",
        enabled: true,
        trigger: { triggerType: "once", runAt: Date.now() + 60_000 },
        execution: {
          mode: "agent",
          providerId: "codex",
          model: "gpt-5",
          reasoningLevel: "high",
          permissionMode: "auto",
          prompt: "poke target thread",
          targetThreadId: "thr_agy_target",
          environment: { type: "project-default" },
        },
        origin: "human",
      }),
    ).rejects.toThrow(/interactive-only/u);
    expect(sendMock).not.toHaveBeenCalled();

    threadProviderId = "codex";

    const allowed = await service.create({
      projectId: PROJECT_ID,
      name: "Target flips to AGY before run",
      enabled: true,
      trigger: { triggerType: "once", runAt: Date.now() + 60_000 },
      execution: {
        mode: "agent",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
        permissionMode: "auto",
        prompt: "poke target thread",
        targetThreadId: "thr_target_flipped",
        environment: { type: "project-default" },
      },
      origin: "human",
    });

    threadProviderId = "acp-antigravity";
    await service.run({ projectId: PROJECT_ID, automationId: allowed.id });

    await vi.waitFor(() =>
      expect(
        service.runs({
          projectId: PROJECT_ID,
          automationId: allowed.id,
          limit: 1,
        }).runs[0]?.status,
      ).toBe("failed"),
    );
    expect(sendMock).not.toHaveBeenCalled();

    await host.harness.dispose();
  });
});
