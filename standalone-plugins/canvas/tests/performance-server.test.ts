import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { CanvasService } from "../lib/service";
import { ProjectService } from "../lib/project";
import { SourceService } from "../lib/sources";
import { canvasMigrations } from "../lib/storage";

const hosts: FakePluginHost[] = [];

function createServices() {
  const host = createFakePluginHost({ pluginId: "canvas" });
  hosts.push(host);
  host.api.storage.migrate(host.api.storage.database(), canvasMigrations);
  const service = new CanvasService(host.api);
  const sources = new SourceService(host.api);
  const projects = new ProjectService(host.api, service, sources);

  return { host, db: host.api.storage.database(), service, projects };
}

afterEach(() => {
  hosts.splice(0);
});

describe("canvas server caches and batching", () => {
  it("keeps CanvasService.board cache coherent across writes and direct DB updates", () => {
    const { db, service } = createServices();
    service.enable("thr_cache", "user");

    const firstRev = service.add(
      "thr_cache",
      [{ id: "card1", kind: "note", title: "Initial", body: "v1" }],
      "agent",
    );

    const first = service.board("thr_cache");
    const hit = service.board("thr_cache");

    expect(first?.revision).toBe(firstRev.revision);
    expect(hit).toBe(first);

    service.markSeen("thr_cache", firstRev.revision);
    const seen = service.board("thr_cache");

    expect(seen?.seenRevision).toBe(firstRev.revision);
    expect(seen).not.toBe(first);

    db.prepare("UPDATE canvas_threads SET seen_revision = 0 WHERE thread_id = ?").run("thr_cache");
    const invalidated = service.board("thr_cache");

    expect(invalidated?.seenRevision).toBe(0);
  });

  it("matches per-thread link + resolveBoard + getSection in batched linksAndSections", () => {
    const { service, projects } = createServices();
    service.enable("thr_origin", "agent");
    service.add("thr_origin", [{ id: "orig_n1", kind: "note", title: "Origin" }], "agent");

    projects.adopt({
      projectId: "proj_batch",
      threadId: "thr_origin",
      title: "Adopted Section",
      actor: "human",
    });

    const adoptedSection = projects
      .get("proj_batch")
      .sections.find((s) => s.originThreadId === "thr_origin");

    if (!adoptedSection) throw new Error("Missing adopted section");

    projects.putChat({
      projectId: "proj_batch",
      threadId: "thr_spawned",
      regionId: adoptedSection.id,
      anchorKind: "section",
      anchorId: adoptedSection.id,
      x: 10,
      y: 20,
      role: "spawned",
      actor: "human",
    });

    const ids = [adoptedSection.id, "thr_origin", "thr_spawned", "thr_unlinked"];
    const batched = projects.linksAndSections(ids);

    for (const id of ids) {
      const expectedLink = projects.link(id);

      const expectedSection = expectedLink?.regionId
        ? projects.getSection(expectedLink.regionId)
        : projects.getSection(projects.resolveBoard(id));

      expect(batched.get(id)).toEqual({
        link: expectedLink,
        section: expectedSection,
      });
    }
  });
});
