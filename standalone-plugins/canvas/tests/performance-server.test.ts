import { asOwner, ownerAudience } from "./caller.ts";
import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { boardBatchOutputSchema } from "../contract";
import { projectCanvasSchema } from "../project-contract";
import type { Rect } from "../lib/layout";
import {
  bufferedWorldWindow,
  buildSpatialIndex,
  mergeVisibleWithHysteresis,
  querySpatialIndex,
} from "../lib/spatial";
import { CanvasService } from "../lib/service";
import { ProjectService } from "../lib/project";
import { SourceService } from "../lib/sources";
import { canvasMigrations } from "../lib/storage";
import plugin from "../server";

const hosts: FakePluginHost[] = [];

function createServices() {
  const host = createFakePluginHost({ pluginId: "canvas" });
  hosts.push(host);
  host.api.storage.migrate(host.api.storage.database(), canvasMigrations);
  const service = new CanvasService(host.api, ownerAudience);
  const sources = new SourceService(host.api, ownerAudience);
  const projects = new ProjectService(host.api, service, sources, ownerAudience);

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

  it("returns boards, bound sources, and prepared media manifests in a single board.batch RPC", async () => {
    const host = createFakePluginHost({ pluginId: "canvas" });
    hosts.push(host);
    plugin(host.api);
    const db = host.api.storage.database();

    const created = projectCanvasSchema.parse(
      await host.harness.callRpc(
        "project.section.create",
        {
          projectId: "proj_rpc_batch",
          title: "Batch Section",
          x: 0,
          y: 0,
          actor: "human",
        },
        asOwner,
      ),
    );

    const section = created.sections[0];

    if (section === undefined) throw new Error("Expected created section");

    const assetId = "f".repeat(64);

    db.prepare("INSERT INTO assets (id, mime, content) VALUES (?, ?, ?)").run(
      assetId,
      "image/png",
      Buffer.from([1, 2, 3, 4]),
    );

    const seededManifest = {
      width: 800,
      height: 600,
      animated: false,
      originalUrl: `/api/v1/plugins/canvas/http/asset?id=${assetId}`,
      variants: [
        {
          width: 640,
          height: 480,
          mime: "image/webp" as const,
          lossless: true as const,
          url: `/api/v1/plugins/canvas/http/asset-preview?id=${assetId}&width=640`,
        },
      ],
    };

    db.prepare("INSERT INTO canvas_media (asset_id, manifest_json) VALUES (?, ?)").run(
      assetId,
      JSON.stringify(seededManifest),
    );

    await host.harness.callRpc(
      "source.put",
      {
        board: { sectionId: section.id },
        source: {
          id: "src-metrics",
          title: "Metrics",
          provider: "manual",
          intervalSeconds: 0,
          config: {},
        },
      },
      asOwner,
    );

    await host.harness.callRpc(
      "node.add",
      {
        board: { sectionId: section.id },
        nodes: [
          {
            id: "metric-card",
            kind: "note",
            title: "Bound metric",
            binding: { sourceId: "src-metrics", view: "metric" },
          },
        ],
      },
      asOwner,
    );

    db.prepare(
      "INSERT INTO nodes (thread_id, id, kind, ord, section, title, body, tone, pinned, href, language, html, options_json, recommended, progress, state, asset_id, x, y, archived, created_revision, updated_revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      section.id,
      "photo-card",
      "image",
      1,
      "Overview",
      "Preview",
      null,
      "neutral",
      0,
      null,
      null,
      null,
      "[]",
      null,
      null,
      null,
      assetId,
      null,
      null,
      0,
      1,
      1,
      Date.now(),
    );

    const parsed = boardBatchOutputSchema.parse(
      await host.harness.callRpc(
        "board.batch",
        {
          boards: [{ sectionId: section.id }, { sectionId: "sec_missing" }],
          includeSources: true,
          includeMedia: true,
        },
        asOwner,
      ),
    );

    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]?.key).toBe(section.id);
    expect(parsed.entries[0]?.board?.nodes).toHaveLength(2);
    expect(parsed.entries[0]?.sources).toHaveLength(1);
    expect(parsed.entries[1]).toEqual({ key: "sec_missing", board: null });
    expect(parsed.media).toEqual([{ assetId, manifest: seededManifest }]);
  });

  it("queries SpatialIndex, bufferedWorldWindow, and mergeVisibleWithHysteresis accurately", () => {
    const rects = new Map<string, Rect>([
      ["a", { x: 0, y: 0, width: 300, height: 200 }],
      ["b", { x: 1000, y: 0, width: 300, height: 200 }],
      ["c", { x: 5000, y: 5000, width: 300, height: 200 }],
    ]);

    const index = buildSpatialIndex(rects);
    const hits = querySpatialIndex(index, { x: -50, y: -50, width: 1400, height: 400 });
    expect([...hits].sort()).toEqual(["a", "b"]);

    const buffered = bufferedWorldWindow(
      { x: 0, y: 0, zoom: 1 },
      { width: 390, height: 844 },
      1.5,
      2400,
    );

    expect(buffered).not.toBeNull();

    if (buffered === null) throw new Error("Expected buffered window");
    expect(buffered.width).toBeGreaterThanOrEqual(390 + 4800);
    expect(buffered.height).toBeGreaterThanOrEqual(844 + 4800);

    const kept = mergeVisibleWithHysteresis(
      rects,
      { x: 0, y: 0, width: 400, height: 400 },
      { x: -100, y: -100, width: 1500, height: 600 },
      new Set(["b", "c"]),
    );

    expect([...kept].sort()).toEqual(["a", "b"]);
  });
});
