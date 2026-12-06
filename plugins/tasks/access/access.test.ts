import type {
  ExperimentalPluginRpcCallerUser,
  ExperimentalPluginRpcHandlerContext,
} from "@omnyo/plugin-sdk";
import {
  createCleanupStack,
  createFakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { OWNER, PRIYA, SAM, TEAM, makeTask } from "../test-fixtures";
import { OWNER_ACTIONS, TASKS_RPC_ACCESS } from "./rules";
import {
  canAdmin,
  canDeleteTask,
  canRead,
  canUnlinkChat,
  canWrite,
  cliActor,
  requireAdmin,
  requireDeleteTask,
  requireTeamMember,
  requireUnlinkChat,
  resolveHttpActor,
  resolveRpcActor,
  resolveToolActor,
  systemActor,
  WorkAccessError,
} from ".";

const cleanups = createCleanupStack();

afterEach(() => cleanups.run());

function setup() {
  const host = createFakePluginHost({ pluginId: "tasks" });
  cleanups.add(() => host.harness.dispose());
  host.harness.experimental_setTeamMembers(TEAM);

  return host;
}

function context(
  principal: ExperimentalPluginRpcCallerUser | null,
): ExperimentalPluginRpcHandlerContext {
  return {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_callerUser: principal,
    experimental_signal: new AbortController().signal,
  };
}

describe("Work actor resolution", () => {
  it("uses the authenticated principal and roster display metadata", () => {
    const { api } = setup();

    expect(resolveRpcActor(api, context(PRIYA))).toEqual({
      ...PRIYA,
      displayName: "Priya Shah",
      githubLogin: "priya-s",
      via: "app",
      threadId: null,
    });
    expect(
      resolveHttpActor(api, {
        get: (key) => (key === "omnyoPluginCallerSurface" ? "app" : PRIYA),
      }),
    ).toEqual(resolveRpcActor(api, context(PRIYA)));
  });

  it("keeps an admin's identity and member-level task controls across surfaces", () => {
    const { api } = setup();
    const admin = { userId: "usr_admin", role: "admin" } as const;
    const actor = resolveRpcActor(api, context(admin));
    expect(actor).toMatchObject(admin);
    expect(canRead(actor)).toBe(true);
    expect(canWrite(actor)).toBe(true);
    expect(canAdmin(actor)).toBe(false);
    expect(canDeleteTask(actor, { creatorUserId: PRIYA.userId })).toBe(false);
    expect(canDeleteTask(actor, { creatorUserId: admin.userId })).toBe(true);
    expect(
      cliActor(api, { experimental_callerUser: admin, callerSurface: "cli" }),
    ).toMatchObject({ ...admin, via: "cli" });
    expect(
      resolveRpcActor(api, { ...context(admin), callerSurface: "agent" }),
    ).toMatchObject({ ...admin, via: "agent" });
    expect(
      resolveHttpActor(api, {
        get: (key) => (key === "omnyoPluginCallerSurface" ? "cli" : admin),
      }),
    ).toMatchObject({ ...admin, via: "cli" });
  });

  it.each(["admin", "member"] as const)(
    "rejects a reserved owner identity with the %s role on every boundary",
    (role) => {
      const { api } = setup();
      const invalid = { userId: "local-owner", role };
      expect(() => resolveRpcActor(api, context(invalid))).toThrow(
        "Work caller identity is inconsistent.",
      );
      expect(() =>
        resolveHttpActor(api, {
          get: (key) => (key === "omnyoPluginCallerSurface" ? "app" : invalid),
        }),
      ).toThrow("Work caller identity is inconsistent.");
      expect(() =>
        cliActor(api, {
          experimental_callerUser: invalid,
          callerSurface: "cli",
        }),
      ).toThrow("Work caller identity is inconsistent.");
    },
  );

  it("rejects plugin RPC callers even when they carry an owner principal", () => {
    const { api } = setup();

    expect(() =>
      resolveRpcActor(api, {
        ...context(OWNER),
        experimental_caller: { kind: "plugin", pluginId: "other" },
      }),
    ).toThrow("Work does not accept calls from other plugins.");
    expect(() => resolveRpcActor(api, context(null))).toThrow(
      "Work needs a signed-in team member.",
    );
    expect(resolveHttpActor(api, { get: () => undefined })).toBeNull();
  });

  it("keeps fixed owner identity without a lazily created roster row", () => {
    const { api, harness } = setup();
    harness.experimental_setTeamMembers([]);

    expect(resolveRpcActor(api, context(OWNER))).toMatchObject({
      ...OWNER,
      displayName: "Owner",
      githubLogin: null,
    });
    expect(cliActor(api)).toMatchObject({ ...OWNER, via: "cli" });
    expect(requireTeamMember(api, OWNER.userId)).toBe(OWNER.userId);
    expect(resolveToolActor(api, "thr_owner")).toMatchObject({
      ...OWNER,
      via: "agent",
      threadId: "thr_owner",
    });
  });

  it("accepts signed-in RPC users without roster metadata but not unknown assignees", () => {
    const { api } = setup();
    const principal = { userId: "usr_new", role: "member" } as const;

    expect(resolveRpcActor(api, context(principal))).toMatchObject({
      ...principal,
      displayName: "usr_new",
      githubLogin: null,
    });
    expect(() => requireTeamMember(api, principal.userId)).toThrow(
      "That person is not on this team.",
    );
    expect(requireTeamMember(api, null)).toBeNull();
    expect(requireTeamMember(api, PRIYA.userId)).toBe(PRIYA.userId);
  });

  it("derives a tool actor from the server-owned chat and rejects unknown owners", () => {
    const { api, harness } = setup();
    harness.experimental_setThreadOwner("thr_priya", PRIYA.userId);
    harness.experimental_setThreadOwner("thr_removed", null);
    harness.experimental_setThreadOwner("thr_unknown", "usr_unknown");

    expect(resolveToolActor(api, "thr_priya")).toMatchObject({
      ...PRIYA,
      via: "agent",
      threadId: "thr_priya",
    });

    for (const threadId of ["thr_removed", "thr_unknown"]) {
      expect(() => resolveToolActor(api, threadId)).toThrow(
        "This chat has no known owner, so it cannot change Work items.",
      );
    }
  });

  it("rejects a removed chat owner and applies only current ownership after rejoining", () => {
    const { api, harness } = setup();
    harness.experimental_setThreadOwner("thr_priya", PRIYA.userId);
    harness.experimental_setTeamMembers(
      TEAM.filter((member) => member.userId !== PRIYA.userId),
    );

    expect(() => resolveToolActor(api, "thr_priya")).toThrow(
      "This chat has no known owner, so it cannot change Work items.",
    );

    harness.experimental_setTeamMembers(
      TEAM.map((member) =>
        member.userId === PRIYA.userId
          ? { ...member, role: "admin" as const, membershipGeneration: 2 }
          : member,
      ),
    );
    const rejoined = resolveToolActor(api, "thr_priya");

    expect(rejoined).toMatchObject({ userId: PRIYA.userId, role: "admin" });
    expect(canAdmin(rejoined)).toBe(false);
    expect(canDeleteTask(rejoined, { creatorUserId: PRIYA.userId })).toBe(true);
    expect(canDeleteTask(rejoined, { creatorUserId: SAM.userId })).toBe(false);
    expect(canUnlinkChat(rejoined, { ownerUserId: PRIYA.userId })).toBe(true);
    expect(canUnlinkChat(rejoined, { ownerUserId: SAM.userId })).toBe(false);
  });

  it("fails closed for tool ownership when the host has no team API", () => {
    const { api } = setup();
    const olderHost = { ...api, experimental_team: undefined };

    expect(resolveRpcActor(olderHost, context(OWNER))).toMatchObject({
      ...OWNER,
      displayName: "Owner",
    });
    expect(() => resolveToolActor(olderHost, "thr_owner")).toThrow(
      WorkAccessError,
    );
    expect(() => requireTeamMember(olderHost, PRIYA.userId)).toThrow(
      "That person is not on this team.",
    );
    expect(systemActor()).toMatchObject({ displayName: "Work", via: "system" });
  });
});

describe("Work object permissions", () => {
  it("allows a creator or owner to delete, independently of the assignee", () => {
    const { api } = setup();
    const owner = resolveRpcActor(api, context(OWNER));
    const priya = resolveRpcActor(api, context(PRIYA));
    const sam = resolveRpcActor(api, context(SAM));

    const task = makeTask({
      creatorUserId: PRIYA.userId,
      ownerUserId: SAM.userId,
    });

    expect(canRead(priya)).toBe(true);
    expect(canWrite(priya)).toBe(true);
    expect(canAdmin(priya)).toBe(false);
    expect(canDeleteTask(priya, task)).toBe(true);
    expect(canDeleteTask(owner, task)).toBe(true);
    expect(canDeleteTask(sam, task)).toBe(false);
    expect(() => requireDeleteTask(sam, task)).toThrow(
      `Only the workspace owner or the person who created ${task.key} can delete it.`,
    );
    expect(() => requireAdmin(priya, "manage folders")).toThrow(
      "Only the workspace owner can manage folders.",
    );
    expect(() => requireDeleteTask(priya, task)).not.toThrow();
    expect(() => requireAdmin(owner, "manage folders")).not.toThrow();
  });

  it("allows chat unlinking only by the workspace owner or chat owner", () => {
    const { api } = setup();
    const owner = resolveRpcActor(api, context(OWNER));
    const priya = resolveRpcActor(api, context(PRIYA));

    expect(canUnlinkChat(priya, { ownerUserId: PRIYA.userId })).toBe(true);
    expect(canUnlinkChat(owner, { ownerUserId: PRIYA.userId })).toBe(true);
    expect(canUnlinkChat(priya, { ownerUserId: null })).toBe(false);
    expect(() =>
      requireUnlinkChat(priya, { ownerUserId: OWNER.userId }),
    ).toThrow(
      "Only the workspace owner or the chat's owner can unlink this chat.",
    );
    expect(() =>
      requireUnlinkChat(priya, { ownerUserId: PRIYA.userId }),
    ).not.toThrow();
  });
});

describe("Milestone access rules", () => {
  it("manages milestones with the project-management capability and assigns them with task updates", () => {
    expect(TASKS_RPC_ACCESS.createMilestone).toBe(
      TASKS_RPC_ACCESS.updateProject,
    );
    expect(TASKS_RPC_ACCESS.updateMilestone).toBe(
      TASKS_RPC_ACCESS.updateProject,
    );
    expect(TASKS_RPC_ACCESS.reorderMilestone).toBe(
      TASKS_RPC_ACCESS.updateProject,
    );
    expect(TASKS_RPC_ACCESS.deleteMilestone).toBe(
      TASKS_RPC_ACCESS.deleteProject,
    );
    expect(TASKS_RPC_ACCESS.listMilestones).toBe(TASKS_RPC_ACCESS.listProjects);
    expect(TASKS_RPC_ACCESS.updateTask).toBe("member");
  });

  it("names the owner-only milestone action for members", () => {
    const { api } = setup();
    const priya = resolveRpcActor(api, context(PRIYA));

    expect(OWNER_ACTIONS.createMilestone).toBe("manage milestones");
    expect(() => requireAdmin(priya, OWNER_ACTIONS.deleteMilestone!)).toThrow(
      "Only the workspace owner can manage milestones.",
    );
  });
});
