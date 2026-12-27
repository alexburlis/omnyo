import { describe, it, expect, vi } from "vitest";
import {
  getSessionById,
  hostDaemonSessions,
  setNativeClaudeProfilesOwnerPilot,
} from "@omnyo/db";
import { eq } from "drizzle-orm";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  listQueuedCommands,
} from "../helpers/commands.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { manageClaudeProfiles } from "../../src/services/providers/claude-profiles.js";
import { readEnvironmentCapabilities } from "../../src/services/providers/capability-inventory.js";
import * as pluginContributions from "../../src/services/plugins/plugin-agent-contributions.js";

function fixture(h: TestAppHarness, id: string) {
  const { host, session } = seedHostSession(h.deps, {
    id,
    name: "Same Mac",
    platform: "linux",
  });

  const { project } = seedProjectWithSource(h.deps, { hostId: id });

  const env = seedEnvironment(h.deps, {
    projectId: project.id,
    hostId: id,
    path: "/private/fixture",
  });

  const read = () =>
    h.app.request("/api/v1/environments/" + env.id + "/capabilities");

  return { host, session, env, read };
}

async function probe(
  h: TestAppHarness,
  f: ReturnType<typeof fixture>,
  ready: boolean,
  change?: () => void | Promise<void>,
) {
  const request = f.read();

  const q = await waitForQueuedCommand(
    h,
    (r) =>
      r.command.type === "host.capabilities_v1" && r.row.hostId === f.host.id,
  );

  const command = q.command;

  if (command.type !== "host.capabilities_v1") throw Error("wrong command");
  expect(command.workspaceContext.workspacePath).toBe(f.env.path);
  expect(command.providers.map((p) => p.provider)).toContain("codex");
  await change?.();
  await reportQueuedCommandSuccess(h, q, {
    providers: command.providers.map((p) => ({
      provider: p.provider,
      status: ready ? ("ready" as const) : ("unauthenticated" as const),
      version: "2.3.4",
    })),
    acp: command.acp.map(() => ready),
    profiles: null,
    mcp: ready
      ? [
          {
            source: "claude-user",
            group: 1,
            transport: "http",
            disabled: false,
          },
          { source: "workspace", group: 1, transport: "stdio", disabled: true },
        ]
      : [],
    unreadable: [],
  });
  const response = await request;
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const json = await response.json();
  expect(JSON.stringify(json)).not.toContain("/private/fixture");

  return json;
}

describe("machine capability observations", () => {
  it("binds readiness to the selected host and keeps conflicting MCP evidence separate", async () => {
    await withTestHarness(async (h) => {
      const a = fixture(h, "host-a");
      const b = fixture(h, "host-b");

      const [first, second] = await Promise.all([
        probe(h, a, true),
        probe(h, b, false),
      ]);

      expect(first).toMatchObject({
        state: "current",
        rows: expect.arrayContaining([
          expect.objectContaining({
            label: "Codex",
            authorized: "yes",
            interactive: "yes",
            unattended: "unknown",
            observed: "unknown",
          }),
          expect.objectContaining({
            label: "MCP 1",
            configured: "yes",
            authorized: "unknown",
            interactive: "unknown",
          }),
          expect.objectContaining({
            label: "MCP 1",
            configured: "yes",
            authorized: "unknown",
            interactive: "no",
          }),
        ]),
      });
      expect(second).toMatchObject({
        rows: expect.arrayContaining([
          expect.objectContaining({
            label: "Codex",
            authorized: "no",
            interactive: "no",
          }),
        ]),
      });
      await expect(
        readEnvironmentCapabilities(
          h.deps,
          a.env.id,
          "unrelated",
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ status: 404 });
      h.hub.unregisterDaemon(a.session.id);
      expect(await (await a.read()).json()).toEqual({ state: "offline" });
    });
  });
  it("discards a profile result when the account is disabled during inspection", async () => {
    await withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (h) => {
        const f = fixture(h, "profile-host");
        setNativeClaudeProfilesOwnerPilot(h.db, true);

        const result = await probe(h, f, true, async () => {
          const profileId = "00000000-0000-4000-8000-000000000001";

          const disable = manageClaudeProfiles(h.deps, {
            hostId: f.host.id,
            action: "disable",
            profileId,
          });

          const command = await waitForQueuedCommand(
            h,
            (r) => r.command.type === "claude-profile/manage",
          );

          await reportQueuedCommandSuccess(h, command, {
            action: "disable",
            profileId,
            disabledAt: new Date(1000).toISOString(),
          });
          await disable;
        });

        expect(result).toEqual({ state: "changed" });
      },
    );
  });
  it("rejects pending evidence when providers or ownership configuration change", async () => {
    await withTestHarness(async (h) => {
      const a = fixture(h, "host-launcher");

      const registered = h.deps.providerRegistry.list();
      expect(registered.some((p) => p.info.id === "acp-antigravity")).toBe(
        true,
      );
      const effective = vi.spyOn(h.deps.providerRegistry, "list");
      expect(
        await probe(h, a, true, () => {
          effective.mockReturnValue(
            registered.map((p) =>
              p.info.id === "acp-antigravity"
                ? {
                    ...p,
                    bridgeOptions: {
                      acpLaunchSpec: { command: "replacement-agent" },
                    },
                  }
                : p,
            ),
          );
        }),
      ).toEqual({ state: "changed" });
      effective.mockRestore();
      const b = fixture(h, "host-profile");
      expect(
        await probe(h, b, true, () =>
          setNativeClaudeProfilesOwnerPilot(h.db, true),
        ),
      ).toEqual({ state: "changed" });
      const old = fixture(h, "host-old");
      expect(
        await probe(h, old, true, () => {
          h.db
            .update(hostDaemonSessions)
            .set({ protocolVersion: 271 })
            .where(eq(hostDaemonSessions.id, old.session.id))
            .run();
          fixture(h, "host-replacement");
        }),
      ).toEqual({ state: "changed" });
      expect(
        getSessionById(h.db, { sessionId: old.session.id })?.protocolVersion,
      ).toBe(271);
      expect(await (await old.read()).json()).toEqual({ state: "unsupported" });
      expect(listQueuedCommands(h, "thread.start")).toHaveLength(0);
    });
  });

  it("reports Account Pooler coverage as authorized instead of Not logged in", async () => {
    const spy = vi
      .spyOn(pluginContributions, "resolvePluginProviderEnvHealth")
      .mockImplementation(async ({ providerId }) =>
        providerId === "claude-code"
          ? {
              label: "Account Pooler",
              statusMessage: "Covered by Account Pooler.",
            }
          : null,
      );

    try {
      await withTestHarness(async (h) => {
        const host = fixture(h, "host-pooled");
        const result = await probe(h, host, false);

        expect(result).toMatchObject({
          state: "current",
          rows: expect.arrayContaining([
            expect.objectContaining({
              label: "Claude Code",
              account: "Account Pooler",
              authorized: "yes",
              interactive: "yes",
              next: "Covered by Account Pooler.",
            }),
            expect.objectContaining({
              label: "Codex",
              authorized: "no",
              interactive: "no",
            }),
          ]),
        });
      });
    } finally {
      spy.mockRestore();
    }
  });
});
