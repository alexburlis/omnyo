import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { afterEach, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { Board, CanvasRpcContract } from "../contract";
import { CanvasSidebarView, groupCanvases } from "../components/canvas-sidebar";
import { useProjectSidebarData } from "../components/project-data";
import { useOverviewBoards } from "../components/overview-boards";
import { CanvasLoadStatus } from "../components/load-status";
import { emptyServerCanvas } from "./fixtures/project-canvas";

type SummaryContract = Pick<CanvasRpcContract, "access.viewer" | "project.get" | "project.unseen">;

type SectionContract = Pick<CanvasRpcContract, "board.get">;

afterEach(cleanup);

function deferred<Value>() {
  let resolve: (value: Value) => void = () => {};

  let reject: (reason: Error) => void = () => {};

  const promise = new Promise<Value>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });

  return { promise, resolve, reject };
}

it("keeps available canvas links visible beside pending and failed list reads", () => {
  const groups = groupCanvases({
    viewer: { userId: "local-owner", role: "owner" },
    entries: [],
    ownerProjects: [{ id: "ready", name: "Available canvas" }],
  });

  const retry = vi.fn();

  const view = renderSlot(
    {
      component: () => (
        <CanvasSidebarView
          groups={groups}
          teamName={null}
          activeProjectId={null}
          error="List failed · diagnostic abc"
          loading
          onRetry={retry}
          onOpen={() => {}}
        />
      ),
    },
    {},
  );

  expect(view.getByRole("button", { name: /Available canvas/u })).toBeTruthy();
  expect(view.getByRole("alert").textContent).toContain("diagnostic abc");
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();
});

it("publishes project content before unread metadata or another project finishes and retries one project", async () => {
  const pendingProject = deferred<ReturnType<typeof emptyServerCanvas>>();
  const unread = deferred<{ sectionIds: string[] }>();

  const projects = ["progressive-ready", "progressive-later"].map((id) => ({
    id,
    name: id,
    isPersonal: false,
    href: "/compose",
    settingsHref: "/settings",
  }));

  let readyReads = 0;
  let fail = true;
  let laterReads = 0;

  function Probe() {
    const { entry, retryProject } = useProjectSidebarData(projects);

    return (
      <>
        {entry.value?.map((row) => (
          <div key={row.projectId}>
            {row.project ? <span>{row.project.projectId} loaded</span> : null}
            {row.pending || row.error || row.unseenError ? (
              <CanvasLoadStatus
                label={row.projectId}
                error={row.error ?? row.unseenError}
                onRetry={() => retryProject(row.projectId)}
              />
            ) : null}
          </div>
        ))}
      </>
    );
  }

  const view = renderSlot<Record<string, never>, SummaryContract>(
    { component: Probe },
    {},
    {
      pluginId: "canvas",
      rpc: {
        "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
        "project.get": ({ projectId }) => {
          if (projectId === "progressive-ready") {
            readyReads++;

            return emptyServerCanvas(projectId);
          }

          laterReads++;

          if (fail) return pendingProject.promise;

          return emptyServerCanvas(projectId);
        },
        "project.unseen": ({ projectId }) =>
          projectId === "progressive-ready" ? unread.promise : { sectionIds: [] },
      },
    },
  );

  await view.findByText("progressive-ready loaded");
  expect(view.getByRole("status", { name: "Loading progressive-later" })).toBeTruthy();
  await act(async () => pendingProject.reject(new Error("Project failed · diagnostic p")));
  expect((await view.findByRole("alert")).textContent).toContain("diagnostic p");
  fail = false;
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText("progressive-later loaded");
  expect(laterReads).toBe(2);
  expect(readyReads).toBe(1);
  await act(async () => unread.resolve({ sectionIds: [] }));
});

it("isolates section failures, retains a successful section and retries just the failed section", async () => {
  const later = deferred<{ board: Board }>();
  const reads = new Map<string, number>();
  const ids = ["sec_ready", "sec_failed", "sec_later"];

  function Probe() {
    const { boards, load } = useOverviewBoards(ids);

    return (
      <>
        {ids.map((id) => {
          const row = boards.get(id);

          return (
            <div key={id}>
              {row?.kind === "ready" ? (
                <>
                  <span>{id} loaded</span>
                  <button onClick={() => void load(id)}>Refresh {id}</button>
                </>
              ) : null}
              {!row || row.kind === "error" || row.error ? (
                <CanvasLoadStatus label={id} error={row?.error} onRetry={() => void load(id)} />
              ) : null}
            </div>
          );
        })}
      </>
    );
  }

  const view = renderSlot<Record<string, never>, SectionContract>(
    { component: Probe },
    {},
    {
      pluginId: "canvas",
      rpc: {
        "board.get": ({ board }) => {
          if (!board || !("sectionId" in board)) throw new Error("Expected a section reference");
          const id = board.sectionId;
          const count = (reads.get(id) ?? 0) + 1;
          reads.set(id, count);

          if (id === "sec_later") return later.promise;

          if ((id === "sec_failed" && count === 1) || (id === "sec_ready" && count === 2))
            throw new Error("Section failed · diagnostic xyz");

          return {
            board: {
              threadId: id,
              revision: 1,
              seenRevision: 1,
              sections: [],
              nodes: [],
              edges: [],
            },
          };
        },
      },
    },
  );

  await view.findByText("sec_ready loaded");
  expect((await view.findByRole("alert")).textContent).toContain("diagnostic xyz");
  expect(view.getByRole("status", { name: "Loading sec_later" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText("sec_failed loaded");
  await waitFor(() => expect(reads.get("sec_ready")).toBe(1));
  fireEvent.click(view.getByRole("button", { name: "Refresh sec_ready" }));
  await view.findByRole("alert");
  expect(view.getByText("sec_ready loaded")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  expect(reads.get("sec_failed")).toBe(2);
  await act(async () =>
    later.resolve({
      board: {
        threadId: "sec_later",
        revision: 1,
        seenRevision: 1,
        sections: [],
        nodes: [],
        edges: [],
      },
    }),
  );
});

it("bounds project and unread reads independently while metadata is pending", async () => {
  const ids = Array.from({ length: 9 }, (_, index) => `queue-project-${index}`);
  const gates = ids.map(() => deferred<ReturnType<typeof emptyServerCanvas>>());
  const unread = deferred<{ sectionIds: string[] }>();
  const projectReads: string[] = [];
  const unreadReads: string[] = [];

  function Probe() {
    const { entry } = useProjectSidebarData(
      ids.map((id) => ({
        id,
        name: id,
        isPersonal: false,
        href: "/compose",
        settingsHref: "/settings",
      })),
    );

    return (
      <>
        {entry.value.map((row) =>
          row.project ? <span key={row.projectId}>{row.projectId} loaded</span> : null,
        )}
      </>
    );
  }

  const view = renderSlot<Record<string, never>, SummaryContract>(
    { component: Probe },
    {},
    {
      pluginId: "canvas",
      rpc: {
        "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
        "project.get": ({ projectId }) => {
          projectReads.push(projectId);

          const gate = gates[ids.indexOf(projectId)];

          if (!gate) throw new Error("Unexpected project");

          return gate.promise;
        },
        "project.unseen": ({ projectId }) => {
          unreadReads.push(projectId);

          return unread.promise;
        },
      },
    },
  );

  await waitFor(() => expect(projectReads).toHaveLength(8));
  expect(unreadReads).toHaveLength(8);
  await act(async () => gates[0]?.resolve(emptyServerCanvas(ids[0] ?? "")));
  await waitFor(() => expect(projectReads).toHaveLength(9));
  expect(unreadReads).toHaveLength(8);
  await act(async () => {
    ids.forEach((id, index) => gates[index]?.resolve(emptyServerCanvas(id)));
    unread.resolve({ sectionIds: [] });
  });
  await view.findByText("queue-project-8 loaded");
  await waitFor(() => expect(unreadReads).toHaveLength(9));
});

it("discards cached and pending summary data when the viewer epoch changes", async () => {
  const oldUnread = deferred<{ sectionIds: string[] }>();
  const nextProject = deferred<ReturnType<typeof emptyServerCanvas>>();
  let generation = 1;
  let projectReads = 0;

  const projects = [
    {
      id: "epoch-project",
      name: "Epoch",
      isPersonal: false,
      href: "/compose",
      settingsHref: "/settings",
    },
  ];

  function Probe() {
    const { entry } = useProjectSidebarData(projects);

    return (
      <>
        {entry.value.map((row) => (
          <div key={row.projectId}>
            {row.project ? `revision ${row.project.revision}` : "pending"}
            {row.unseen.join(",")}
          </div>
        ))}
      </>
    );
  }

  const view = renderSlot<Record<string, never>, SummaryContract>(
    { component: Probe },
    {},
    {
      pluginId: "canvas",
      rpc: {
        "access.viewer": () => ({
          userId: "local-owner",
          role: "owner",
          membershipGeneration: generation,
        }),
        "project.get": () =>
          ++projectReads === 1
            ? { ...emptyServerCanvas("epoch-project"), revision: 1 }
            : nextProject.promise,
        "project.unseen": () => (generation === 1 ? oldUnread.promise : { sectionIds: [] }),
      },
    },
  );

  await view.findByText("revision 1");
  generation = 2;
  await view.emitRealtime("canvas.access.changed", { projectId: "epoch-project" });
  await waitFor(() => expect(view.queryByText("revision 1")).toBeNull());
  await act(async () => oldUnread.resolve({ sectionIds: ["private-old-unread"] }));
  expect(view.queryByText(/private-old-unread/u)).toBeNull();
  await act(async () =>
    nextProject.resolve({ ...emptyServerCanvas("epoch-project"), revision: 2 }),
  );
  await view.findByText("revision 2");
});

async function renderFailedUnread() {
  let call: ReturnType<typeof vi.spyOn> | undefined;
  const reads = { project: 0, unread: 0 };

  const projects = [
    {
      id: "unread-retry",
      name: "Unread",
      isPersonal: false,
      href: "/compose",
      settingsHref: "/settings",
    },
  ];

  function Probe() {
    const rpc = useRpc<SummaryContract>();
    useEffect(() => {
      const spy = vi.spyOn(rpc, "call");
      call = spy;

      return () => spy.mockRestore();
    }, [rpc]);

    const { entry, retryProject } = useProjectSidebarData(projects);

    return (
      <>
        {entry.value.map((row) => (
          <div key={row.projectId}>
            {row.project ? "Project ready" : null}
            {row.unseenError ? (
              <CanvasLoadStatus
                label="Unread"
                error={row.unseenError}
                onRetry={() => retryProject(row.projectId)}
              />
            ) : null}
          </div>
        ))}
      </>
    );
  }

  const view = renderSlot<Record<string, never>, SummaryContract>(
    { component: Probe },
    {},
    {
      pluginId: "canvas",
      rpc: {
        "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
        "project.get": () => {
          reads.project++;

          return emptyServerCanvas("unread-retry");
        },
        "project.unseen": () => {
          if (++reads.unread === 1) throw new Error("Unread failed");

          return { sectionIds: [] };
        },
      },
    },
  );

  await view.findByText("Project ready");
  await view.findByRole("alert");

  return { view, call, reads };
}

it("opts sidebar unread reads into connection and timeout retries", async () => {
  const { call } = await renderFailedUnread();
  expect(call).toHaveBeenCalledWith(
    "project.unseen",
    { projectId: "unread-retry" },
    {
      pageLoad: true,
      timeoutMs: 10_000,
      retryOnConnectionError: true,
      retryOnHeaderTimeout: true,
      retryOnBodyTimeout: true,
    },
  );
});

it("retries failed unread metadata without refetching the healthy project", async () => {
  const { view, reads } = await renderFailedUnread();
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  expect(reads).toEqual({ project: 1, unread: 2 });
});
