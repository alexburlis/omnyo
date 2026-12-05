import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { CanvasAccess, type Actor } from "../lib/access";
import type { Audience } from "../lib/board-notifications";
import { CanvasService } from "../lib/service";
import { ProjectService } from "../lib/project";
import { SourceService } from "../lib/sources";
import { sourceInputSchema } from "../source-contract";
import { withTeam } from "./caller";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
});

const owner: Actor = { userId: "local-owner", role: "owner", via: "rpc" };

function setup() {
  const host = withTeam(createFakePluginHost({ pluginId: "canvas" }));
  hosts.push(host);
  let access: CanvasAccess | undefined;

  const requireAccess = () => {
    if (!access) throw new Error("Access not initialized");

    return access;
  };

  const audience: Audience = {
    board: (key) => requireAccess().boardAudience(key),
    project: (id) => requireAccess().projectAudience(id),
  };

  const service = new CanvasService(host.api, audience);
  const sources = new SourceService(host.api, audience);
  const projects = new ProjectService(host.api, service, sources, audience);
  access = new CanvasAccess(host.api, service);
  projects.ensureCanvas("p");

  return { host, service, sources, projects, access };
}

describe("Canvas realtime audiences", () => {
  it.each([
    { visibility: "private", expected: ["local-owner"] },
    { visibility: "team", expected: ["local-owner", "u_priya", "u_sam"] },
    { visibility: "people", expected: ["local-owner", "u_priya"] },
  ] as const)(
    "audiences every project, board, source, unlink and reconcile signal on $visibility",
    async ({ visibility, expected }) => {
      const f = setup();
      f.access.set(owner, {
        projectId: "p",
        visibility,
        members: visibility === "people" ? [{ userId: "u_priya", level: "edit" }] : undefined,
      });
      const section = f.projects.createSection({ projectId: "p", title: "Shared", actor: "human" });
      f.service.add(section.id, [{ id: "note", kind: "note", title: "Progress" }], "human");
      f.sources.upsert(
        section.id,
        sourceInputSchema.parse({ id: "metrics", title: "Metrics", provider: "manual" }),
      );
      f.sources.push(section.id, {
        sourceId: "metrics",
        columns: [{ key: "value", label: "Value", type: "number" }],
        rows: [{ value: 1 }],
      });
      f.projects.putChat({
        projectId: "p",
        threadId: "thr_card",
        anchorKind: "section",
        regionId: section.id,
        x: 0,
        y: 0,
        actor: "human",
      });
      f.projects.removeThread("thr_card");
      await vi.waitFor(() =>
        expect(
          f.host.harness.realtimeSignals.some((signal) => signal.channel === "canvas.changed"),
        ).toBe(true),
      );

      const threadOwner = (id: string) =>
        f.host.api.experimental_team?.getThreadOwnerUserId(id) ?? null;

      const beforeArchive = f.host.harness.realtimeSignals.length;
      f.projects.reconcile([], 1000, threadOwner);
      f.projects.reconcile([], 1000 + 30 * 24 * 60 * 60 * 1000, threadOwner);
      expect(f.host.harness.realtimeSignals.length).toBeGreaterThan(5);
      expect(new Set(f.host.harness.realtimeSignals.map((signal) => signal.channel))).toEqual(
        new Set([
          "canvas.changed",
          "canvas.project.changed",
          "canvas.sources.changed",
          "canvas.access.changed",
        ]),
      );

      for (const signal of f.host.harness.realtimeSignals.slice(0, beforeArchive))
        expect(signal.userIds).toEqual([...expected]);
      const removalSignals = f.host.harness.realtimeSignals.slice(beforeArchive);

      for (const signal of removalSignals) {
        if (signal.channel === "canvas.access.changed") {
          expect(signal.userIds).toEqual(expected.filter((id) => id !== "local-owner"));
          expect(signal.payload).toEqual({ projectId: "p" });
        } else {
          expect(signal.userIds).toEqual(["local-owner"]);
        }
      }

      expect(
        f.host.api.storage
          .database()
          .prepare("SELECT project_id FROM canvas_projects WHERE project_id='p'")
          .get(),
      ).toBeUndefined();
    },
  );
  it("keeps chat-board and source signals owner-only", async () => {
    const f = setup();
    f.service.enable("thr_owner", "user");
    f.service.add("thr_owner", [{ id: "note", kind: "note", title: "Private" }], "human");
    f.sources.upsert(
      "thr_owner",
      sourceInputSchema.parse({ id: "metrics", title: "Metrics", provider: "manual" }),
    );
    await vi.waitFor(() =>
      expect(
        f.host.harness.realtimeSignals.some((signal) => signal.channel === "canvas.changed"),
      ).toBe(true),
    );

    for (const signal of f.host.harness.realtimeSignals)
      expect(signal.userIds).toEqual(["local-owner"]);
  });
  it("notifies removed readers once when sharing narrows", () => {
    const f = setup();
    f.access.set(owner, { projectId: "p", visibility: "team" });
    const before = f.host.harness.realtimeSignals.length;
    f.access.set(owner, { projectId: "p", visibility: "private" });
    const narrowed = f.host.harness.realtimeSignals.slice(before);
    expect(narrowed).toHaveLength(2);

    expect(narrowed).toEqual([
      expect.objectContaining({
        channel: "canvas.access.changed",
        payload: { projectId: "p" },
        userIds: ["local-owner", "u_priya", "u_sam"],
      }),
      expect.objectContaining({
        channel: "canvas.project.changed",
        userIds: ["local-owner"],
      }),
    ]);
    expect(f.access.projectAudience("p")).toEqual(["local-owner"]);
  });
  it("uses the resolved audience for adopted and returned board notifications", async () => {
    const f = setup();
    f.service.enable("thr_origin", "user");
    f.service.add("thr_origin", [{ id: "note", kind: "note", title: "Origin" }], "human");
    await vi.waitFor(() =>
      expect(
        f.host.harness.realtimeSignals.some((signal) => signal.channel === "canvas.changed"),
      ).toBe(true),
    );
    f.access.set(owner, { projectId: "p", visibility: "team" });
    const before = f.host.harness.realtimeSignals.length;

    const section = f.projects.adopt({
      projectId: "p",
      threadId: "thr_origin",
      title: "Adopted",
      actor: "human",
    });

    await vi.waitFor(() =>
      expect(
        f.host.harness.realtimeSignals
          .slice(before)
          .some((signal) => signal.channel === "canvas.changed"),
      ).toBe(true),
    );

    const adopted = f.host.harness.realtimeSignals
      .slice(before)
      .filter((signal) => signal.channel === "canvas.changed");

    expect(adopted.length).toBeGreaterThan(0);

    for (const signal of adopted)
      expect(signal.userIds).toEqual(["local-owner", "u_priya", "u_sam"]);
    const returning = f.host.harness.realtimeSignals.length;
    f.projects.return({ projectId: "p", sectionId: section.id, actor: "human" });

    const returned = f.host.harness.realtimeSignals
      .slice(returning)
      .filter((signal) => signal.channel === "canvas.changed");

    expect(returned.length).toBeGreaterThan(0);
    expect(returned).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ threadId: "thr_origin" }),
        userIds: ["local-owner"],
      }),
    );
  });
});
