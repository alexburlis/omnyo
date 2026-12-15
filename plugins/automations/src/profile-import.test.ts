import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type {
  BotSourceDirectory,
  ExperimentalPluginRpcHandlerContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  profileRpcContract,
  type ProfileProposal,
  type ProfileReceipt,
  type ProfileInstall,
} from "./profile-contract.js";
import { inspectProfileSource } from "./profile-package.js";
import { applyProfile, listProfiles } from "./bot-profile-store.js";
import { emptyLocal } from "./bot-profile-contract.js";
import { createAccessStore } from "./bot-access-store.js";
import plugin from "./server.js";

const projectId = "project_recipient";

const original = {
  schemaVersion: 1,
  revision: 1,
  title: "Fictional workflow",
  description: "Examples only",
  skills: [],
  trigger: {
    kind: "weekly",
    weekday: 1,
    time: "09:00",
    timezone: "America/Toronto",
  },
  flow: { kind: "prompt", prompt: "Summarize supplied notes." },
};

const admin = {
  callerSurface: "app",
  experimental_caller: { kind: "client" },
  experimental_callerUser: { role: "owner", userId: "owner" },
  experimental_signal: new AbortController().signal,
  experimental_humanActionContext: {
    ownerKey: "workspace",
    sessionId: "owner",
    expiresAt: Number.MAX_SAFE_INTEGER,
    ownerInteractive: true,
    ownerAdminInteractive: true,
  },
} as const;

const portableProfile = {
  kind: "omnyo-profile",
  schemaVersion: 1,
  packageId: "triage",
  revision: 7,
  profile: {
    name: "Reports",
    handle: "triage",
    role: "Review reports.",
    capabilities: ["issues.read", "github.checks.read", "memory.read"],
    skills: [
      {
        id: "issues.sort",
        version: "1.0.0",
        sha256: "ab".repeat(32),
        required: true,
      },
    ],
    schedules: [{ id: "weekly", trigger: original.trigger }],
  },
  workflow: { ...original, inputs: [] },
};

const initial: ProfileProposal = {
  requestId: "first",
  projectId,
  target: { kind: "new", name: "Reports", handle: "triage" },
  choices: {},
  source: { kind: "package", text: JSON.stringify(portableProfile) },
};

async function profileFixture() {
  let live = true;

  const remote = vi.fn(async (): Promise<never> => {
    throw new Error("Unexpected worker or external operation");
  });

  const installed = vi.fn(
    async ({ treeDigest }: { treeDigest: string }) =>
      treeDigest === "bc".repeat(32),
  );

  const directory: BotSourceDirectory = {
    registerReader: vi.fn(),
    register: vi.fn(),
    activeGrantSession: (user, session) =>
      live && user === "owner" && session === "owner",
    checkScope: () => "allowed",
    read: remote,
    inspect: (pluginId) =>
      pluginId !== "workspace-github"
        ? { kind: "missing", publisher: "Omnyo" }
        : {
            kind: "active",
            pluginId,
            artifact: "verified",
            publisher: "Omnyo",
            version: "0.2.3",
            registrationId: "current",
            adapter: {
              contract: "scoped-read-v1",
              describe: remote,
              read: remote,
              test: remote,
              cancel: remote,
              reconcile: remote,
            },
          },
  };

  const projects = new Set([projectId, "mobile"]);

  let host = createFakePluginHost({
    pluginId: "automations",
    sdk: {
      system: { config: async () => ({ primaryHostId: "mac" }) },
      projects: {
        list: async () =>
          [...projects].map((id) => ({ id, name: id, sources: [] })),
      },
      skills: {
        registry: { isInstalled: installed, install: remote, stage: remote },
      },
      threads: { spawn: remote, send: remote },
      plugins: { callRpc: remote },
    },
  });

  const boot = (api: PluginApi) =>
    plugin({ ...api, experimental_botSources: directory });

  await boot(host.api);
  const db = host.api.storage.database();

  const context = {
    ...admin,
    get experimental_humanActionContext() {
      return live ? admin.experimental_humanActionContext : null;
    },
  };

  const rpc = (
    method: string,
    input: unknown,
    ctx: ExperimentalPluginRpcHandlerContext = context,
  ) => host.harness.callRpc(method, input, ctx);

  const review = async (proposal: ProfileProposal) =>
    profileRpcContract.workflow_profile_review.output.parse(
      await rpc("workflow_profile_review", proposal),
    );

  async function saveRequest(
    input: ProfileInstall,
    ctx: ExperimentalPluginRpcHandlerContext = context,
  ) {
    const result = profileRpcContract.workflow_install.output.parse(
      await rpc("workflow_install", input, ctx),
    );

    if (!("kind" in result)) throw new Error("Wrong import owner");

    return result;
  }

  async function prepare(proposal: ProfileProposal) {
    const preview = await review(proposal);

    const input = {
      ...proposal,
      kind: "profile" as const,
      reviewId: preview.reviewId,
      digest: preview.digest,
    };

    return {
      input,
      preview,
      save: (ctx?: ExperimentalPluginRpcHandlerContext) =>
        saveRequest(input, ctx),
    };
  }

  const read = () =>
    listProfiles(host.api.storage.database(), "workspace", projects, null);

  function counts() {
    const active = host.api.storage.database();

    return [
      "bot_profiles",
      "profile_import_revisions",
      "automations",
      "workflow_imports",
    ].map((table) =>
      active
        .prepare("SELECT COUNT(*) FROM " + table)
        .pluck()
        .get(),
    );
  }

  return {
    get host() {
      return host;
    },
    db,
    read,
    projects,
    installed,
    remote,
    rpc,
    review,
    prepare,
    saveRequest,
    counts,
    reload: async () => {
      host = await host.harness.reload(boot);
    },
    revoke: () => {
      live = false;
    },
  };
}

function updateTarget({ profileId, assignmentId, generation }: ProfileReceipt) {
  return { kind: "update" as const, profileId, assignmentId, generation };
}

describe("disabled profile intake", () => {
  it("checks immutable skills locally again at apply and never installs them", async () => {
    const f = await profileFixture();

    try {
      const pin = {
        ...portableProfile.profile.skills[0],
        id: "org/catalog/triage",
        sha256: "bc".repeat(32),
      };

      const proposal = {
        ...initial,
        source: {
          kind: "package" as const,
          text: JSON.stringify({
            ...portableProfile,
            profile: { ...portableProfile.profile, skills: [pin] },
          }),
        },
      };

      const first = await f.prepare(proposal);
      expect(first.preview.missingSkills).toEqual([]);
      expect(f.installed).toHaveBeenCalledWith(
        expect.objectContaining({
          registrySkillId: pin.id,
          treeDigest: pin.sha256,
        }),
      );
      f.installed.mockResolvedValue(false);
      await expect(first.save()).rejects.toThrow("Review");
      expect(f.counts()).toEqual([0, 0, 0, 0]);
      const next = await f.prepare(proposal);
      expect(next.preview.missingSkills).toEqual([pin.id]);
      await next.save();
      expect(f.read()[0]).toMatchObject({ state: "draft", skills: [] });
      expect(f.counts()).toEqual([1, 1, 0, 0]);
      expect(f.remote).not.toHaveBeenCalled();
    } finally {
      await f.host.harness.dispose();
    }
  });

  it("fences both assignments, pins bound jobs and never transfers grants or local settings", async () => {
    const f = await profileFixture();

    try {
      const first = await (await f.prepare(initial)).save();
      const { profileId } = first;

      const apply = (command: Parameters<typeof applyProfile>[3]) => {
        expect(
          applyProfile(
            f.db,
            "workspace",
            crypto.randomUUID(),
            command,
            f.projects,
          ).ok,
        ).toBe(true);
      };

      apply({
        action: "assign",
        profileId,
        revision: 1,
        projectId: "mobile",
        local: { ...emptyLocal(), instructions: "Mobile only" },
      });
      apply({ action: "enable", profileId, revision: 2 });
      const original = f.read()[0]!;
      const web = original.assignments.find((a) => a.projectId === projectId)!;
      apply({
        action: "bind",
        profileId,
        revision: 3,
        assignment: web,
        job: {
          source: "automation",
          sourceId: "existing",
          registration: "current",
        },
      });
      const grants = createAccessStore(f.db);
      const before = f.read()[0]!;

      for (const a of before.assignments) {
        const key = {
          projectId: a.projectId,
          operationId: a.assignmentId,
          revision: 1,
        };

        grants.save("owner", {
          ...key,
          required: true,
          scope: {
            profileId,
            assignmentId: a.assignmentId,
            assignmentRevision: a.revision,
            generation: a.generation,
            workspaceId: "workspace",
            audience: "private",
            hostId: "mac",
            operation: "github.checks.read",
            accountId: "test",
            organizationId: "org",
            resourceId: "target",
            purpose: "Read checks",
            unattended: false,
            rule: null,
          },
        });
        grants.issue(
          "owner",
          "owner",
          {
            ...key,
            reviewId: "ab".repeat(32) + a.assignmentId,
            duration: "project",
            expiresAt: null,
          },
          {
            issuer: "workspace-github",
            version: "0.2.3",
            artifact: "verified",
            contract: "scoped-read-v1",
            connectionRevision: "local",
            accountLabel: "Example",
            resourceLabel: "Web",
          },
          Date.now(),
        );
      }

      const copy = await (
        await f.prepare({
          ...initial,
          requestId: "independent",
          target: { kind: "copy", name: "Reports", handle: "other" },
        })
      ).save();

      const copied = f.read().find((p) => p.profileId === copy.profileId)!;
      expect(copied).toMatchObject({
        state: "draft",
        assignments: [{ projectId, bindings: [] }],
      });
      expect(
        grants.list("owner", "workspace", projectId, copy.assignmentId),
      ).toEqual([]);
      expect(grants.usage("owner", "workspace-github")).toHaveLength(2);

      const update = await f.prepare({
        ...initial,
        target: updateTarget(first),
        requestId: "edit",
        source: { kind: "markdown", text: "Changed role." },
      });

      expect(update.preview.current?.assignments).toHaveLength(2);
      await update.save();
      expect(grants.usage("owner", "workspace-github")).toEqual([]);
      const current = f.read().find((p) => p.profileId === profileId)!;
      expect(current).toMatchObject({ state: "draft", roleRevision: 2 });
      expect(
        current.assignments.find((a) => a.projectId === projectId)?.bindings,
      ).toEqual([
        { source: "automation", sourceId: "existing", roleRevision: 1 },
      ]);

      for (const a of current.assignments)
        expect(a.revision).toBe(
          before.assignments.find((b) => b.assignmentId === a.assignmentId)!
            .revision + 1,
        );

      const rollback = await f.prepare({
        ...initial,
        target: updateTarget(first),
        requestId: "restore",
        source: { kind: "rollback", receiptId: first.receiptId },
      });

      await rollback.save();
      await f.reload();
      expect(f.read().find((p) => p.profileId === profileId)).toMatchObject({
        state: "draft",
        roleRevision: 3,
        role: portableProfile.profile.role,
      });
      const db = f.host.api.storage.database();
      expect(
        db
          .prepare(
            "SELECT count(*) FROM bot_grants WHERE state='revoked' AND revoked_reason='role-import'",
          )
          .pluck()
          .get(),
      ).toBe(2);
      expect(
        db
          .prepare(
            "SELECT restored_from FROM profile_import_revisions WHERE operation='update' AND restored_from IS NOT NULL",
          )
          .pluck()
          .get(),
      ).toBe(first.receiptId);
      expect(
        db.prepare("SELECT count(*) FROM bot_schedules").pluck().get(),
      ).toBe(0);
      expect(
        db.prepare("SELECT count(*) FROM automation_runs").pluck().get(),
      ).toBe(0);
      expect(f.remote).not.toHaveBeenCalled();
    } finally {
      await f.host.harness.dispose();
    }
  });

  it("checks the destination profile limits before review without truncation or writes", async () => {
    const f = await profileFixture();

    try {
      const before = f.counts();
      const name = "N".repeat(100);
      const role = "R".repeat(4000);

      const source = (fields: { name: string; role: string }) => ({
        kind: "package" as const,
        text: JSON.stringify({
          ...portableProfile,
          profile: { ...portableProfile.profile, ...fields },
        }),
      });

      for (const invalid of [
        source({ name: name + "N", role }),
        source({ name, role: role + "R" }),
        { kind: "markdown" as const, text: role + "R" },
        { kind: "orca" as const, text: role + "R" },
      ]) {
        await expect(f.review({ ...initial, source: invalid })).rejects.toThrow(
          /^Unsupported or sensitive profile/,
        );
      }

      const result = await f.review({
        ...initial,
        source: source({ name, role }),
      });

      expect(result.manifest.profile).toMatchObject({ name, role });
      expect(f.counts()).toEqual(before);
    } finally {
      await f.host.harness.dispose();
    }
  });

  it("denies CLI, plugin, member, limited, expired and revoked sessions even with exact review data", async () => {
    const f = await profileFixture();

    try {
      const { save } = await f.prepare(initial);

      for (const context of [
        { ...admin, callerSurface: "cli" as const },
        {
          ...admin,
          experimental_humanActionContext: {
            ...admin.experimental_humanActionContext,
            sessionId: "",
          },
        },
        {
          ...admin,
          experimental_humanActionContext: {
            ...admin.experimental_humanActionContext,
            expiresAt: Number.NaN,
          },
        },
        { ...admin, experimental_callerUser: null },
        {
          ...admin,
          experimental_callerUser: { role: "admin" as const, userId: "other" },
        },
        {
          ...admin,
          experimental_caller: { kind: "plugin" as const, pluginId: "other" },
        },
        {
          ...admin,
          experimental_callerUser: { role: "member" as const, userId: "other" },
        },
        {
          ...admin,
          experimental_humanActionContext: {
            ...admin.experimental_humanActionContext!,
            ownerAdminInteractive: false,
          },
        },
        {
          ...admin,
          experimental_humanActionContext: {
            ...admin.experimental_humanActionContext!,
            expiresAt: Date.now(),
          },
        },
        { ...admin, experimental_humanActionContext: null },
      ])
        await expect(save(context)).rejects.toThrow(
          /owner app|verified owner|target project/,
        );
      await expect(
        save({
          ...admin,
          experimental_callerUser: { role: "owner", userId: "changed-owner" },
        }),
      ).rejects.toThrow(/Review|target project/);

      const changedWorkspace = {
        ...admin,
        experimental_humanActionContext: {
          ...admin.experimental_humanActionContext,
          ownerKey: "different",
        },
      };

      await expect(save(changedWorkspace)).rejects.toThrow(
        /Review|target project/,
      );
      const begin = save();
      f.revoke();
      await expect(begin).rejects.toThrow(
        /owner app|verified owner|target project/,
      );
      expect(f.counts()).toEqual([0, 0, 0, 0]);
      expect(f.remote).not.toHaveBeenCalled();
    } finally {
      await f.host.harness.dispose();
    }
  });

  it("reconciles retries across restart, exports selected fields and allocates an independent copy", async () => {
    const f = await profileFixture();

    try {
      const { save, input, preview } = await f.prepare(initial);
      expect(preview.missingSkills).toEqual(["issues.sort"]);
      expect(preview.unavailable).toContain("issues.read");
      expect(preview.unavailable).toContain("memory.read");
      expect(preview.unavailable).not.toContain("github.checks.read");
      const [created, duplicate] = await Promise.all([save(), save()]);
      expect(created).toEqual(duplicate);
      await f.reload();
      expect(await f.saveRequest(input)).toEqual(created);
      expect(
        await f.rpc("workflow_profile_status", {
          projectId,
          requestId: input.requestId,
          digest: input.digest,
        }),
      ).toEqual(created);
      const again = await f.prepare({ ...initial, requestId: "again" });
      expect(again.preview.previous).toEqual(created);
      expect(await again.save()).toEqual(created);
      const { profileId, generation, assignmentId } = created;

      const exported = profileRpcContract.workflow_profile_export.output.parse(
        await f.rpc("workflow_profile_export", {
          profileId,
          generation,
          assignmentId,
          projectId,
        }),
      );

      expect(exported.text).not.toMatch(
        /excluded|assignment|enabled|grant|command|privateNote/i,
      );
      expect(
        (await inspectProfileSource({ kind: "package", text: exported.text }))
          .manifest,
      ).toEqual(portableProfile);

      const other = await profileFixture();

      try {
        const secondInstall = await other.prepare({
          ...initial,
          source: { kind: "package", text: exported.text },
        });

        expect(secondInstall.preview.previous).toBeNull();
        const saved = await secondInstall.save();
        expect(saved.handle).toBe(created.handle);
        expect(saved.profileId).not.toBe(created.profileId);
        expect(other.read()).toHaveLength(1);
      } finally {
        await other.host.harness.dispose();
      }

      const copy = await f.prepare({
        ...initial,
        requestId: "copy",
        target: { kind: "copy", handle: "other", name: "Reports" },
      });

      const second = await copy.save();
      expect(second.profileId).not.toBe(created.profileId);
      expect(second.assignmentId).not.toBe(created.assignmentId);
      expect(second.disabled).toBe(true);
      expect(f.counts()).toEqual([2, 2, 0, 0]);
      expect(f.remote).not.toHaveBeenCalled();
    } finally {
      await f.host.harness.dispose();
    }
  });

  it.each(["orca", "markdown", "package"] as const)(
    "reviews local and incoming %s edits for exactly one shared profile",
    async (kind) => {
      const f = await profileFixture();

      try {
        const first = await (await f.prepare(initial)).save();

        const copy = await (
          await f.prepare({
            ...initial,
            requestId: "copy",
            target: { kind: "copy", name: "Reports", handle: "other" },
          })
        ).save();

        const apply = (command: Parameters<typeof applyProfile>[3]) => {
          expect(
            applyProfile(
              f.db,
              "workspace",
              crypto.randomUUID(),
              command,
              f.projects,
            ).ok,
          ).toBe(true);
        };

        apply({
          action: "assign",
          profileId: first.profileId,
          revision: 1,
          projectId: "mobile",
          local: emptyLocal(),
        });

        function edit(role: string, revision: number) {
          apply({
            action: "update",
            profileId: first.profileId,
            revision,
            role: {
              name: "Reports",
              handle: "triage",
              role,
              playbook: "Local only",
              skills: [],
            },
          });
        }

        edit("Local edit", 2);

        const text =
          kind === "package"
            ? JSON.stringify({
                ...portableProfile,
                revision: 8,
                profile: { ...portableProfile.profile, role: "Incoming edit" },
              })
            : "Incoming edit";

        const update = {
          ...initial,
          target: updateTarget(first),
          requestId: "update",
          source: { kind, text },
        };

        const conflict = await f.prepare(update);
        expect(conflict.preview.current?.assignments).toHaveLength(2);
        expect(conflict.preview.changes).toContainEqual({
          field: "role",
          base: "Review reports.",
          local: "Local edit",
          incoming: "Incoming edit",
          conflict: true,
          selected: null,
        });
        await expect(conflict.save()).rejects.toThrow("Resolve");
        expect(f.counts()).toEqual([2, 2, 0, 0]);
        const choose = { ...update, choices: { role: "incoming" as const } };
        const stale = await f.prepare(choose);
        edit("Second local edit", 3);
        await expect(stale.save()).rejects.toThrow(/Review|target project/);
        const fresh = await f.prepare(choose);
        expect(
          fresh.preview.changes.find((c) => c.field === "role")?.local,
        ).toBe("Second local edit");
        const result = await fresh.save();
        expect(result).toMatchObject({
          profileId: first.profileId,
          revision: 5,
          disabled: true,
        });
        const read = f.read;
        expect(read().find((p) => p.profileId === copy.profileId)?.role).toBe(
          "Review reports.",
        );
        expect(read().find((p) => p.profileId === first.profileId)?.role).toBe(
          "Incoming edit",
        );

        const rollback = await f.prepare({
          ...update,
          requestId: "restore",
          source: { kind: "rollback", receiptId: first.receiptId },
        });

        expect(await rollback.save()).toMatchObject({
          profileId: first.profileId,
          revision: 6,
          disabled: true,
        });
        expect(read().find((p) => p.profileId === first.profileId)?.role).toBe(
          "Review reports.",
        );
        expect(f.counts()).toEqual([2, 4, 0, 0]);
        expect(f.remote).not.toHaveBeenCalled();
      } finally {
        await f.host.harness.dispose();
      }
    },
  );

  it("rolls back both writes on revocation inside the commit and accepts no later retry", async () => {
    const f = await profileFixture();

    try {
      const { save } = await f.prepare(initial);
      f.db.function("expire_owner", () => {
        f.revoke();

        return 1;
      });
      f.db.exec(
        "CREATE TRIGGER expire_review AFTER INSERT ON profile_import_revisions BEGIN SELECT expire_owner(); END;",
      );

      await expect(save()).rejects.toThrow(
        /owner app|verified owner|target project/,
      );
      await expect(save()).rejects.toThrow(
        /owner app|verified owner|target project/,
      );
      expect(f.counts()).toEqual([0, 0, 0, 0]);
    } finally {
      await f.host.harness.dispose();
    }
  });

  it("blocks changed files, collisions, reassignment, bad recurrence and a partial transaction", async () => {
    const f = await profileFixture();

    try {
      const { input, save } = await f.prepare(initial);
      await expect(
        f.saveRequest(
          { ...input, source: { kind: "markdown", text: "Changed" } },
          admin,
        ),
      ).rejects.toThrow(/Review|target project/);

      const bad = {
        ...portableProfile,
        profile: {
          ...portableProfile.profile,
          schedules: [
            {
              id: "morning",
              trigger: { kind: "schedule", cron: "unknown", timezone: "UTC" },
            },
          ],
        },
      };

      await expect(
        f.review({
          ...initial,
          source: { kind: "package", text: JSON.stringify(bad) },
        }),
      ).rejects.toThrow();
      f.db.exec(
        "CREATE TRIGGER abort_save BEFORE INSERT ON profile_import_revisions BEGIN SELECT RAISE(ABORT, 'Aborted'); END;",
      );
      await expect(save()).rejects.toThrow("Aborted");
      expect(f.counts()).toEqual([0, 0, 0, 0]);
      f.db.exec("DROP TRIGGER abort_save");
      f.projects.delete(projectId);
      await expect(save()).rejects.toThrow("Review");
      expect(f.counts()).toEqual([0, 0, 0, 0]);
      f.projects.add(projectId);
      const first = await save();

      const collision = await f.prepare({
        ...initial,
        requestId: "next",
        target: { kind: "copy", handle: "triage", name: "Reports" },
      });

      expect(collision.preview.collision?.profileId).toBe(first.profileId);
      await expect(collision.save()).rejects.toThrow("Resolve");

      const next = await f.prepare({
        ...initial,
        requestId: "update",
        target: updateTarget(first),
      });

      f.db.exec("UPDATE bot_assignments SET generation=2");
      await expect(next.save()).rejects.toThrow(/Review|target project/);
      expect(f.counts()).toEqual([1, 1, 0, 0]);
    } finally {
      await f.host.harness.dispose();
    }
  });
});
