import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { ProjectSource } from "@omnyo/domain";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectResponse,
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  projectsQueryKey,
  sidebarNavigationQueryKey,
  threadsQueryKey,
} from "../queries/query-keys";
import {
  applyProjectCreateResult,
  applyProjectDeleteResult,
  applyProjectUpdateResult,
  beginProjectCreateTransaction,
  beginProjectDeleteTransaction,
  beginProjectReorderTransaction,
  beginProjectSourceAddLocalTransaction,
  beginProjectSourceRemoveTransaction,
  beginProjectUpdateTransaction,
  completeProjectCreateTransaction,
  completeProjectDeleteTransaction,
  completeProjectReorderTransaction,
  completeProjectSourceAddLocalTransaction,
  createOptimisticProjectId,
  isOptimisticProjectId,
  resolvePendingProjectId,
  rollbackProjectCreateTransaction,
  rollbackProjectDeleteTransaction,
  rollbackProjectReorderTransaction,
  rollbackProjectSourceAddLocalTransaction,
  rollbackProjectSourceRemoveTransaction,
  rollbackProjectUpdateTransaction,
} from "./project-cache-owner";

function makeSource(overrides: Partial<ProjectSource> = {}): ProjectSource {
  return {
    id: "src_1",
    projectId: "proj_1",
    type: "local_path",
    hostId: "host_1",
    path: "/repos/proj_1",
    isDefault: true,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

describe("project sidebar cache order", () => {
  it("appends new projects and removes deleted projects without moving Personal", () => {
    const queryClient = new QueryClient();

    const navigation = makeSidebarBootstrapResponse({
      projects: [makeProjectWithThreadsResponse({ id: "proj_old" })],
      orderedProjectIds: ["proj_personal", "proj_old"],
    });

    queryClient.setQueryData(sidebarNavigationQueryKey(), navigation);
    applyProjectCreateResult({
      queryClient,
      project: makeProjectResponse({ id: "proj_new" }),
    });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_personal", "proj_old", "proj_new"],
      },
    );

    applyProjectDeleteResult({ queryClient, projectId: "proj_old" });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_personal", "proj_new"],
        projects: [expect.objectContaining({ id: "proj_new" })],
      },
    );
  });
});

describe("project optimistic transactions", () => {
  it("creates an optimistic project with temp ID, resolves pending ID, and swaps on completion", async () => {
    const queryClient = new QueryClient();
    const optimisticId = createOptimisticProjectId();
    expect(isOptimisticProjectId(optimisticId)).toBe(true);

    queryClient.setQueryData(projectsQueryKey(), [
      makeProjectResponse({ id: "proj_existing", name: "Existing" }),
    ]);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        projects: [
          makeProjectWithThreadsResponse({
            id: "proj_existing",
            name: "Existing",
          }),
        ],
        orderedProjectIds: ["proj_existing", "proj_personal"],
      }),
    );

    const transaction = beginProjectCreateTransaction({
      optimisticId,
      queryClient,
      request: {
        name: "Alpha",
        source: { type: "local_path", hostId: "host_1", path: "/repos/alpha" },
      },
    });

    expect(queryClient.getQueryData(projectsQueryKey())).toHaveLength(2);
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_existing", "proj_personal", optimisticId],
        projects: [
          expect.objectContaining({ id: "proj_existing" }),
          expect.objectContaining({ id: optimisticId, name: "Alpha" }),
        ],
      },
    );

    const pendingResolution = resolvePendingProjectId(optimisticId);

    const realProject = makeProjectResponse({
      id: "proj_real",
      name: "Alpha",
      sources: [
        makeSource({
          id: "src_real",
          projectId: "proj_real",
          path: "/repos/alpha",
        }),
      ],
    });

    completeProjectCreateTransaction({
      project: realProject,
      queryClient,
      transaction,
    });

    await expect(pendingResolution).resolves.toBe("proj_real");
    await expect(resolvePendingProjectId(optimisticId)).resolves.toBe(
      "proj_real",
    );
    expect(queryClient.getQueryData(projectsQueryKey())).toEqual([
      expect.objectContaining({ id: "proj_existing" }),
      realProject,
    ]);
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_existing", "proj_personal", "proj_real"],
        projects: [
          expect.objectContaining({ id: "proj_existing" }),
          expect.objectContaining({ id: "proj_real", name: "Alpha" }),
        ],
      },
    );
  });

  it("rolls back optimistic project creation and rejects pending ID resolution", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(projectsQueryKey(), []);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        projects: [],
        orderedProjectIds: ["proj_personal"],
      }),
    );

    const transaction = beginProjectCreateTransaction({
      queryClient,
      request: {
        name: "Broken",
        source: { type: "local_path", hostId: "host_1", path: "/repos/broken" },
      },
    });

    const pendingResolution = resolvePendingProjectId(
      transaction.optimisticProjectId,
    );

    rollbackProjectCreateTransaction({
      error: new Error("create failed"),
      queryClient,
      transaction,
    });

    await expect(pendingResolution).rejects.toThrow("create failed");
    expect(queryClient.getQueryData(projectsQueryKey())).toEqual([]);
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_personal"],
        projects: [],
      },
    );
  });

  it("syncs personalProject and standard projects on optimistic update and rollback", () => {
    const queryClient = new QueryClient();

    const personal = makeProjectWithThreadsResponse({
      id: "proj_personal",
      kind: "personal",
      name: "Personal",
    });

    const standard = makeProjectWithThreadsResponse({
      id: "proj_1",
      name: "Original",
    });

    queryClient.setQueryData(projectsQueryKey(), [
      makeProjectResponse({ id: "proj_1", name: "Original" }),
      makeProjectResponse({
        id: "proj_personal",
        kind: "personal",
        name: "Personal",
      }),
    ]);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        personalProject: personal,
        projects: [standard],
        orderedProjectIds: ["proj_1", "proj_personal"],
      }),
    );

    const personalTx = beginProjectUpdateTransaction({
      projectId: "proj_personal",
      patch: { name: "My Space" },
      queryClient,
    });

    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        personalProject: expect.objectContaining({ name: "My Space" }),
      },
    );
    expect(queryClient.getQueryData(projectsQueryKey())).toEqual([
      expect.objectContaining({ id: "proj_1", name: "Original" }),
      expect.objectContaining({ id: "proj_personal", name: "My Space" }),
    ]);

    rollbackProjectUpdateTransaction({ queryClient, transaction: personalTx });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        personalProject: expect.objectContaining({ name: "Personal" }),
      },
    );

    applyProjectUpdateResult({
      project: makeProjectResponse({
        id: "proj_personal",
        kind: "personal",
        name: "Persisted Personal",
      }),
      queryClient,
    });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        personalProject: expect.objectContaining({
          name: "Persisted Personal",
        }),
      },
    );
  });

  it("optimistically deletes and rolls back projects and their threads", () => {
    const queryClient = new QueryClient();

    const project = makeProjectWithThreadsResponse({
      id: "proj_1",
      name: "Delete me",
      threads: [makeThreadListEntry({ id: "thr_1", projectId: "proj_1" })],
    });

    queryClient.setQueryData(projectsQueryKey(), [
      makeProjectResponse({ id: "proj_1", name: "Delete me" }),
    ]);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        projects: [project],
        orderedProjectIds: ["proj_1", "proj_personal"],
      }),
    );
    queryClient.setQueryData(threadsQueryKey(), [
      makeThreadListEntry({ id: "thr_1", projectId: "proj_1" }),
      makeThreadListEntry({ id: "thr_2", projectId: "proj_personal" }),
    ]);

    const transaction = beginProjectDeleteTransaction({
      projectId: "proj_1",
      queryClient,
    });

    expect(queryClient.getQueryData(projectsQueryKey())).toEqual([]);
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_personal"],
        projects: [],
      },
    );
    expect(queryClient.getQueryData(threadsQueryKey())).toEqual([
      expect.objectContaining({ id: "thr_2" }),
    ]);

    rollbackProjectDeleteTransaction({ queryClient, transaction });
    expect(queryClient.getQueryData(projectsQueryKey())).toEqual([
      expect.objectContaining({ id: "proj_1" }),
    ]);
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_1", "proj_personal"],
        projects: [expect.objectContaining({ id: "proj_1" })],
      },
    );
    expect(queryClient.getQueryData(threadsQueryKey())).toHaveLength(2);

    const tx2 = beginProjectDeleteTransaction({
      projectId: "proj_1",
      queryClient,
    });

    completeProjectDeleteTransaction({ queryClient, transaction: tx2 });
    expect(queryClient.getQueryData(projectsQueryKey())).toEqual([]);
  });

  it("reorders projects optimistically and rolls back on failure", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(projectsQueryKey(), [
      makeProjectResponse({ id: "proj_a", name: "A" }),
      makeProjectResponse({ id: "proj_b", name: "B" }),
      makeProjectResponse({ id: "proj_c", name: "C" }),
    ]);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        projects: [
          makeProjectWithThreadsResponse({ id: "proj_a", name: "A" }),
          makeProjectWithThreadsResponse({ id: "proj_b", name: "B" }),
          makeProjectWithThreadsResponse({ id: "proj_c", name: "C" }),
        ],
        orderedProjectIds: ["proj_a", "proj_b", "proj_c", "proj_personal"],
      }),
    );

    const transaction = beginProjectReorderTransaction({
      projectId: "proj_c",
      previousProjectId: null,
      nextProjectId: "proj_a",
      queryClient,
    });

    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_c", "proj_a", "proj_b", "proj_personal"],
      },
    );

    rollbackProjectReorderTransaction({ queryClient, transaction });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_a", "proj_b", "proj_c", "proj_personal"],
      },
    );

    const tx2 = beginProjectReorderTransaction({
      projectId: "proj_c",
      previousProjectId: null,
      nextProjectId: "proj_a",
      queryClient,
    });

    completeProjectReorderTransaction({
      projects: [
        makeProjectResponse({ id: "proj_c", name: "C" }),
        makeProjectResponse({ id: "proj_a", name: "A" }),
        makeProjectResponse({ id: "proj_b", name: "B" }),
      ],
      queryClient,
      transaction: tx2,
    });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        orderedProjectIds: ["proj_c", "proj_a", "proj_b", "proj_personal"],
      },
    );
  });

  it("adds and removes local project sources optimistically with rollback", () => {
    const queryClient = new QueryClient();
    const initialSource = makeSource({ id: "src_1", projectId: "proj_1" });

    queryClient.setQueryData(projectsQueryKey(), [
      makeProjectResponse({ id: "proj_1", sources: [initialSource] }),
    ]);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        projects: [
          makeProjectWithThreadsResponse({
            id: "proj_1",
            sources: [initialSource],
          }),
        ],
      }),
    );

    const addTx = beginProjectSourceAddLocalTransaction({
      projectId: "proj_1",
      hostId: "host_2",
      path: "/repos/second",
      queryClient,
    });

    expect(
      queryClient.getQueryData<ReturnType<typeof makeProjectResponse>[]>(
        projectsQueryKey(),
      )?.[0]?.sources,
    ).toHaveLength(2);

    rollbackProjectSourceAddLocalTransaction({
      error: new Error("add failed"),
      queryClient,
      transaction: addTx,
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeProjectResponse>[]>(
        projectsQueryKey(),
      )?.[0]?.sources,
    ).toEqual([initialSource]);

    const addTx2 = beginProjectSourceAddLocalTransaction({
      projectId: "proj_1",
      hostId: "host_2",
      path: "/repos/second",
      queryClient,
    });

    const realSource = makeSource({
      id: "src_2",
      projectId: "proj_1",
      hostId: "host_2",
      path: "/repos/second",
      isDefault: false,
    });

    completeProjectSourceAddLocalTransaction({
      source: realSource,
      queryClient,
      transaction: addTx2,
    });

    expect(
      queryClient.getQueryData<ReturnType<typeof makeProjectResponse>[]>(
        projectsQueryKey(),
      )?.[0]?.sources,
    ).toEqual([initialSource, realSource]);

    const removeTx = beginProjectSourceRemoveTransaction({
      projectId: "proj_1",
      sourceId: "src_2",
      queryClient,
    });

    expect(
      queryClient.getQueryData<ReturnType<typeof makeProjectResponse>[]>(
        projectsQueryKey(),
      )?.[0]?.sources,
    ).toEqual([initialSource]);

    rollbackProjectSourceRemoveTransaction({
      queryClient,
      transaction: removeTx,
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeProjectResponse>[]>(
        projectsQueryKey(),
      )?.[0]?.sources,
    ).toEqual([initialSource, realSource]);
  });
});
