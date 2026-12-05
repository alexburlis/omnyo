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
    expect(resolveHttpActor(api, { get: () => PRIYA })).toEqual(
      resolveRpcActor(api, context(PRIYA)),
    );
  });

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
