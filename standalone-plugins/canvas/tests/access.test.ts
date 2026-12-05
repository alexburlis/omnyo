import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { CanvasAccess, readableCanvasSql, type Actor } from "../lib/access";
import { canvasMigrations } from "../lib/storage";
import { team, withTeam } from "./caller";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

const owner: Actor = { userId: "local-owner", role: "owner", via: "rpc" };

const priya: Actor = { userId: "u_priya", role: "member", via: "rpc" };

const sam: Actor = { userId: "u_sam", role: "member", via: "rpc" };

const gone: Actor = { userId: "u_gone", role: "member", via: "rpc" };

function setup() {
  const host = withTeam(createFakePluginHost({ pluginId: "canvas" }));
  hosts.push(host);
  const db = host.api.storage.database();
  host.api.storage.migrate(db, canvasMigrations);
  db.prepare(
    "INSERT INTO canvas_projects(project_id,created_at,home_view_id) VALUES ('p',0,NULL)",
  ).run();

  const access = new CanvasAccess(host.api, {
    resolveBoard: (key) => z.string().parse(key),
  });

  return { host, db, access };
}

describe("Canvas access", () => {
  it.each([
    ["private", "edit", null, null],
    ["team", "view", "view", "view"],
    ["team", "edit", "edit", "edit"],
    ["people", "edit", "edit", null],
    ["people", "view", "view", null],
  ] as const)(
    "matches SQL and per-id decisions for %s %s",
    (visibility, level, expectedPriya, expectedSam) => {
      const { access, db } = setup();
      db.prepare("UPDATE canvas_projects SET visibility=?,team_level=? WHERE project_id='p'").run(
        visibility,
        level,
      );
      db.prepare(
        "INSERT INTO canvas_members(project_id,user_id,level,created_at) VALUES ('p','u_priya',?,0),('p','u_gone','edit',0)",
      ).run(level);

      for (const [actor, expected] of [
        [owner, "owner"],
        [priya, expectedPriya],
        [sam, expectedSam],
        [gone, null],
      ] as const) {
        expect(access.level(actor, "p")).toBe(expected);

        const row = db
          .prepare<[{ uid: string; onTeam: number; generation: number }], { level: string }>(
            readableCanvasSql,
          )
          .get({
            uid: actor.userId,
            generation: 0,
            onTeam: Number(team.some((member) => member.userId === actor.userId)),
          });

        expect(row?.level ?? null).toBe(expected);
      }
    },
  );
  it("keeps admins outside private boards and applies only explicit sharing", () => {
    const { host, access } = setup();
    const admin = { userId: "u_admin", role: "admin" } as const;
    host.harness.experimental_setTeamMembers([...team, { ...team[1]!, ...admin }]);

    const actor = access.resolveActor({
      kind: "rpc",
      context: {
        experimental_caller: { kind: "client" },
        experimental_callerUser: admin,
        callerSurface: "app",
        experimental_signal: new AbortController().signal,
      },
    });

    expect(actor.userId).toBe(admin.userId);
    expect(access.level(actor, "p")).toBeNull();
    expect(access.boardLevel(actor, "owner-chat")).toBeNull();
    expect(() => access.requireWorkspaceOwner(actor)).toThrow("Only the workspace owner");
    access.set(owner, { projectId: "p", visibility: "team", teamLevel: "view" });
    expect(access.level(actor, "p")).toBe("view");
    expect(access.canWrite(actor, { projectId: "p" })).toBe(false);
    access.set(owner, {
      projectId: "p",
      visibility: "people",
      members: [{ userId: admin.userId, level: "edit" }],
    });
    expect(access.canWrite(actor, { projectId: "p" })).toBe(true);
    expect(access.canAdmin(actor, { projectId: "p" })).toBe(false);
    expect(access.get(owner, "p").roster).toContainEqual(expect.objectContaining(admin));
    expect(
      access.resolveActor({
        kind: "cli",
        context: { experimental_callerUser: admin, callerSurface: "cli" },
      }),
    ).toMatchObject(admin);
  });
  it.each(["admin", "member"] as const)(
    "rejects a reserved owner identity with the %s role on every boundary",
    (role) => {
      const { access } = setup();
      const invalid = { userId: "local-owner", role };
      expect(() =>
        access.resolveActor({
          kind: "rpc",
          context: {
            experimental_caller: { kind: "client" },
            experimental_callerUser: invalid,
            callerSurface: "app",
            experimental_signal: new AbortController().signal,
          },
        }),
      ).toThrow("Canvas caller identity is inconsistent.");
      expect(() =>
        access.resolveActor({
          kind: "http",
          context: { get: (key: string) => (key === "omnyoPluginCallerSurface" ? "app" : invalid) },
        }),
      ).toThrow("Canvas caller identity is inconsistent.");
      expect(() =>
        access.resolveActor({
          kind: "cli",
          context: { experimental_callerUser: invalid, callerSurface: "cli" },
        }),
      ).toThrow("Canvas caller identity is inconsistent.");
    },
  );
  it("revokes roster members immediately and removes stale grants on the owner's read", () => {
    const { host, db, access } = setup();
    access.set(owner, {
      projectId: "p",
      visibility: "people",
      members: [{ userId: priya.userId, level: "edit" }],
    });
    expect(access.level(priya, "p")).toBe("edit");
    host.harness.experimental_setTeamMembers(
      team.filter((member) => member.userId !== priya.userId),
    );
    expect(access.level(priya, "p")).toBeNull();
    expect(access.get(owner, "p")).toMatchObject({ people: [], peopleCount: 1 });
    expect(db.prepare("SELECT user_id FROM canvas_members").all()).toEqual([]);
  });
  it.each([
    [1700000000000, 1700000001, "edit"],
    [1700000005000, 1700000001, null],
    [1700000000500, 1700000000, null],
  ] as const)(
    "migrates legacy sharing only when its timestamp proves the current membership",
    (generation, createdAt, expected) => {
      const { host, db } = setup();
      host.harness.experimental_setTeamMembers(
        team.map((member) => ({
          ...member,
          membershipGeneration: member.userId === priya.userId ? generation : 0,
        })),
      );
      db.prepare("UPDATE canvas_projects SET visibility='people'").run();
      db.prepare(
        "INSERT INTO canvas_members(project_id,user_id,level,created_at) VALUES('p','u_priya','edit',?)",
      ).run(createdAt);
      const access = new CanvasAccess(host.api, { resolveBoard: (key) => z.string().parse(key) });
      expect(access.level(priya, "p")).toBe(expected);

      if (expected)
        expect(db.prepare("SELECT membership_generation FROM canvas_members").get()).toEqual({
          membership_generation: generation,
        });
    },
  );

  it("keeps private defaults, owner orphan boards and owner-only chat identity", () => {
    const { host, access } = setup();
    expect(access.level(owner, "missing")).toBe("owner");
    expect(access.level(priya, "missing")).toBeNull();
    host.harness.experimental_setThreadOwner("orphan", null);
    host.harness.experimental_setThreadOwner("chat", "local-owner");
    expect(access.boardLevel(owner, "orphan")).toBe("owner");
    expect(access.boardLevel(priya, "orphan")).toBeNull();
    expect(access.ownerChat(priya, "chat")).toBe(false);
    expect(access.ownerChat(owner, "chat")).toBe(true);
    expect(access.ownerChat(owner, "orphan")).toBe(false);
  });
  it("keeps archived shares private and treats unknown visibility as private", () => {
    const { db, access } = setup();
    db.prepare("UPDATE canvas_projects SET visibility='team',archived_at=1").run();
    expect(access.level(priya, "p")).toBeNull();
    expect(access.level(owner, "p")).toBe("owner");
    db.prepare("UPDATE canvas_projects SET visibility='future',archived_at=NULL").run();
    expect(access.level(priya, "p")).toBeNull();
    expect(access.get(owner, "p").visibility).toBe("private");
    expect(access.projectAudience("p")).toEqual(["local-owner"]);
  });
  it("has no workspace-owner super-reader for another person's private canvas", () => {
    const { db, access } = setup();
    db.prepare("UPDATE canvas_projects SET owner_user_id='u_priya'").run();
    expect(access.level(owner, "p")).toBeNull();
    expect(access.level(priya, "p")).toBe("owner");
  });
  it("publishes both previous and new audiences and preserves an omitted team level", () => {
    const { host, access } = setup();
    access.set(owner, { projectId: "p", visibility: "team", teamLevel: "view" });
    expect(access.projectAudience("p")).toEqual(team.map((member) => member.userId));
    host.harness.realtimeSignals.length = 0;
    expect(access.set(owner, { projectId: "p", visibility: "private" }).teamLevel).toBe("view");
    expect(host.harness.realtimeSignals).toHaveLength(2);

    expect(
      host.harness.realtimeSignals.find((signal) => signal.channel === "canvas.access.changed")
        ?.userIds,
    ).toEqual(team.map((member) => member.userId));
    expect(
      host.harness.realtimeSignals.find((signal) => signal.channel === "canvas.project.changed")
        ?.userIds,
    ).toEqual(["local-owner"]);
    expect(access.projectAudience("p")).toEqual(["local-owner"]);
  });
  it("refuses plugin and anonymous RPC callers and unidentified agent owners", () => {
    const { host, access } = setup();
    expect(() =>
      access.resolveActor({
        kind: "rpc",
        context: {
          experimental_signal: new AbortController().signal,
          callerSurface: "cli",
          experimental_caller: { kind: "plugin", pluginId: "x" },
          experimental_callerUser: owner,
        },
      }),
    ).toThrow("Canvas is not available to other plugins.");
    expect(() =>
      access.resolveActor({
        kind: "rpc",
        context: {
          experimental_signal: new AbortController().signal,
          callerSurface: "plugin",
          experimental_caller: { kind: "client" },
          experimental_callerUser: owner,
        },
      }),
    ).toThrow("Canvas is not available to other plugins.");
    expect(() =>
      access.resolveActor({
        kind: "rpc",
        context: {
          experimental_signal: new AbortController().signal,
          callerSurface: "cli",
          experimental_caller: { kind: "client" },
          experimental_callerUser: null,
        },
      }),
    ).toThrow("Authentication required");
    host.harness.experimental_setThreadOwner("unknown", null);
    expect(() => access.resolveActor({ kind: "agent", context: { threadId: "unknown" } })).toThrow(
      "Canvas could not identify this chat's owner",
    );
    expect(access.resolveActor({ kind: "cli", context: {} })).toMatchObject({
      ...owner,
      via: "cli",
    });
  });
  it("reads the roster once in one guarded call scope", () => {
    const { host, access } = setup();
    access.set(owner, { projectId: "p", visibility: "team" });
    const spy = vi.spyOn(host.api.experimental_team!, "listMembers");
    access.withCall(() => {
      for (let index = 0; index < 64; index++) expect(access.level(priya, "p")).toBe("edit");
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
