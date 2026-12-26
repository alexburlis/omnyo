import type { QueryKey } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  ARCHIVED_THREADS_LIST_KIND,
  THREADS_QUERY_KEY,
  archivedThreadsListQueryKey,
  sidebarNavigationQueryKey,
  threadListQueryKey,
} from "../queries/query-keys";
import {
  getCachedGlobalThreadListInvalidationQueryKeys,
  getCachedProjectThreadListInvalidationQueryKeys,
  readSidebarNavigation,
} from "./query-cache";

describe("query cache thread list invalidation keys", () => {
  it("includes global archived lists in global invalidation", () => {
    const { queryClient } = createQueryClientTestHarness();

    const projectArchivedKey = archivedThreadsListQueryKey({
      projectId: "proj_1",
    });

    const globalArchivedKey = archivedThreadsListQueryKey({});

    const globalChildArchivedKey = archivedThreadsListQueryKey({
      kind: "child",
    });

    queryClient.setQueryData(projectArchivedKey, { pages: [], pageParams: [] });
    queryClient.setQueryData(globalArchivedKey, { pages: [], pageParams: [] });
    queryClient.setQueryData(globalChildArchivedKey, {
      pages: [],
      pageParams: [],
    });

    const queryKeys = getCachedGlobalThreadListInvalidationQueryKeys({
      queryClient,
    });

    expect(queryKeys).toContainEqual(globalArchivedKey);
    expect(queryKeys).toContainEqual(globalChildArchivedKey);
    expect(queryKeys).not.toContainEqual(projectArchivedKey);
  });

  it("excludes archived list keys with unsupported scope filters", () => {
    const { queryClient } = createQueryClientTestHarness();

    const sectionArchivedKey: QueryKey = [
      THREADS_QUERY_KEY,
      ARCHIVED_THREADS_LIST_KIND,
      { sectionId: "sec_work" },
    ];

    const unsectionedArchivedKey: QueryKey = [
      THREADS_QUERY_KEY,
      ARCHIVED_THREADS_LIST_KIND,
      { unsectioned: true },
    ];

    queryClient.setQueryData(sectionArchivedKey, { pages: [], pageParams: [] });
    queryClient.setQueryData(unsectionedArchivedKey, {
      pages: [],
      pageParams: [],
    });

    const queryKeys = getCachedGlobalThreadListInvalidationQueryKeys({
      queryClient,
    });

    expect(queryKeys).not.toContainEqual(sectionArchivedKey);
    expect(queryKeys).not.toContainEqual(unsectionedArchivedKey);
  });

  it("includes archived project lists in project invalidation", () => {
    const { queryClient } = createQueryClientTestHarness();

    const projectArchivedKey = archivedThreadsListQueryKey({
      projectId: "proj_1",
    });

    const projectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "proj_1",
    });

    const otherProjectArchivedKey = archivedThreadsListQueryKey({
      projectId: "proj_2",
    });

    queryClient.setQueryData(projectArchivedKey, { pages: [], pageParams: [] });
    queryClient.setQueryData(projectThreadListKey, []);
    queryClient.setQueryData(otherProjectArchivedKey, {
      pages: [],
      pageParams: [],
    });

    const queryKeys = getCachedProjectThreadListInvalidationQueryKeys({
      projectId: "proj_1",
      queryClient,
    });

    expect(queryKeys).toContainEqual(projectArchivedKey);
    expect(queryKeys).toContainEqual(projectThreadListKey);
    expect(queryKeys).not.toContainEqual(otherProjectArchivedKey);
  });
});

it("checks each cached chat once per snapshot and keeps edits across a move to Personal", async () => {
  const { queryClient } = createQueryClientTestHarness();
  const key = sidebarNavigationQueryKey();

  const projects = Array.from({ length: 10 }, (_, index) => {
    const id = `proj_${index}`;

    return makeProjectWithThreadsResponse({
      id,
      threads: [makeThreadListEntry({ id: `thr_${index}`, projectId: id })],
    });
  });

  const initial = makeSidebarBootstrapResponse({ projects });
  queryClient.setQueryData(key, initial);

  const moved = {
    ...projects[0]!.threads[0]!,
    projectId: initial.personalProject.id,
  };

  const incoming = {
    ...initial,
    projects: projects.slice(1),
    personalProject: { ...initial.personalProject, threads: [moved] },
  };

  let reads = 0;

  const edited = {
    ...moved,
    title: "Edited during refresh",
    get id() {
      reads += 1;

      return moved.id;
    },
  };

  const result = await readSidebarNavigation(queryClient, async () => {
    queryClient.setQueryData(key, {
      ...incoming,
      personalProject: { ...initial.personalProject, threads: [edited] },
    });
    reads = 0;

    return incoming;
  });

  expect(reads).toBeLessThanOrEqual(1);
  expect(result.personalProject.threads).toEqual([edited]);
  expect(result.projects).toEqual(incoming.projects);
});
