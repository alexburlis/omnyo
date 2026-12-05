import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { CanvasService } from "../lib/service";
import { ProjectService } from "../lib/project";
import { SourceService } from "../lib/sources";
import { ownerAudience } from "./caller";

const hosts: FakePluginHost[] = [];

const DAY = 24 * 60 * 60 * 1_000;

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
});

function setup() {
  const host = createFakePluginHost({ pluginId: "canvas" });
  hosts.push(host);
  const service = new CanvasService(host.api, ownerAudience);
  const sources = new SourceService(host.api, ownerAudience);
  const projects = new ProjectService(host.api, service, sources, ownerAudience);
  projects.ensureCanvas("p");
  const db = host.api.storage.database();
  const threadOwner = (id: string) => host.api.experimental_team?.getThreadOwnerUserId(id) ?? null;

  const row = () =>
    db
      .prepare(
        "SELECT owner_user_id,archived_at,revision FROM canvas_projects WHERE project_id='p'",
      )
      .get();

  return { host, service, sources, projects, db, threadOwner, row };
}

describe("Canvas reconcile access safety", () => {
  it("leaves member-owned canvases untouched even after retention", () => {
    const f = setup();
    f.db.prepare("UPDATE canvas_projects SET owner_user_id='u_priya',archived_at=1").run();
    const before = f.row();
    expect(f.projects.reconcile([], 32 * DAY, f.threadOwner)).toEqual([]);
    expect(f.row()).toEqual(before);
  });
  it.each(["chat", "origin", "actor"] as const)(
    "protects member-linked %s references and restores an archived canvas",
    (kind) => {
      const f = setup();
      const section = f.projects.createSection({ projectId: "p", title: "Linked", actor: "human" });

      if (kind === "chat")
        f.projects.putChat({
          projectId: "p",
          threadId: "thr_member",
          regionId: section.id,
          anchorKind: "section",
          x: 0,
          y: 0,
          actor: "human",
        });

      if (kind === "origin")
        f.db
          .prepare("UPDATE canvas_regions SET origin_thread_id='thr_member' WHERE id=?")
          .run(section.id);

      if (kind === "actor")
        f.db
          .prepare(
            "INSERT INTO canvas_change_actors(thread_id,change_id,actor_thread_id) VALUES(?,?,?)",
          )
          .run(section.id, "change", "thr_member");
      f.host.harness.experimental_setThreadOwner("thr_member", "u_priya");
      expect(f.projects.reconcile([], 1000, f.threadOwner)).toEqual([]);
      expect(f.row()).toMatchObject({ archived_at: null });
      f.db.prepare("UPDATE canvas_projects SET archived_at=1").run();
      expect(f.projects.reconcile([], 32 * DAY, f.threadOwner)).toEqual(["p"]);
      expect(f.row()).toMatchObject({ archived_at: null });
      expect(f.projects.get("p").sections).toHaveLength(1);
    },
  );
  it("archives then deletes ordinary missing canvases and their grants", () => {
    const f = setup();
    f.db
      .prepare(
        "INSERT INTO canvas_members(project_id,user_id,level,created_at) VALUES('p','u_priya','view',0)",
      )
      .run();
    expect(f.projects.reconcile([], 1000, f.threadOwner)).toEqual(["p"]);
    expect(f.row()).toMatchObject({ archived_at: 1000 });
    expect(f.projects.reconcile([], 1000 + 30 * DAY - 1, f.threadOwner)).toEqual([]);
    expect(f.projects.reconcile([], 1000 + 30 * DAY, f.threadOwner)).toEqual(["p"]);
    expect(f.row()).toBeUndefined();
    expect(f.db.prepare("SELECT * FROM canvas_members").all()).toEqual([]);
  });
  it("ignores null owners from deleted origin and actor chats", () => {
    const f = setup();

    const section = f.projects.createSection({
      projectId: "p",
      title: "Deleted chats",
      actor: "human",
    });

    f.db
      .prepare("UPDATE canvas_regions SET origin_thread_id='thr_deleted_origin' WHERE id=?")
      .run(section.id);
    f.db
      .prepare(
        "INSERT INTO canvas_change_actors(thread_id,change_id,actor_thread_id) VALUES(?,?,?)",
      )
      .run(section.id, "change", "thr_deleted_actor");
    f.host.harness.experimental_setThreadOwner("thr_deleted_origin", null);
    f.host.harness.experimental_setThreadOwner("thr_deleted_actor", null);
    expect(f.projects.reconcile([], 1000, f.threadOwner)).toEqual(["p"]);
    expect(f.projects.reconcile([], 1000 + 30 * DAY, f.threadOwner)).toEqual(["p"]);
    expect(f.row()).toBeUndefined();
  });
  it("checks beyond 250 owner references without a cap", () => {
    const f = setup();

    const section = f.projects.createSection({
      projectId: "p",
      title: "Many chats",
      actor: "human",
    });

    const insert = f.db.prepare(
      "INSERT INTO canvas_change_actors(thread_id,change_id,actor_thread_id) VALUES(?,?,?)",
    );

    for (let index = 0; index < 250; index += 1) {
      const id = `thr_${String(index).padStart(3, "0")}`;
      insert.run(section.id, `change_${index}`, id);
      f.host.harness.experimental_setThreadOwner(id, "local-owner");
    }

    insert.run(section.id, "last", "thr_z_member");
    f.host.harness.experimental_setThreadOwner("thr_z_member", "u_priya");
    const checked: string[] = [];
    expect(
      f.projects.reconcile([], 1000, (id) => {
        checked.push(id);

        return f.threadOwner(id);
      }),
    ).toEqual([]);
    expect(checked).toHaveLength(251);
    expect(checked).toContain("thr_z_member");
    expect(f.row()).toMatchObject({ archived_at: null });
  });
});
