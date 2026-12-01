import { QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { Environment } from "@omnyo/domain";
import { createAppQueryClient } from "@/lib/query-client";
import { sdk } from "@/lib/sdk";
import { environmentQueryOptions } from "../queries/environment-queries";
import {
  makeEnvironment,
  makeThreadListEntry,
} from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  environmentPullRequestQueryKey,
  environmentQueryKey,
  sidebarNavigationQueryKey,
  threadSearchQueryKey,
} from "../queries/query-keys";
import {
  applyEnvironmentUpdateResult,
  beginEnvironmentNameUpdateTransaction,
  beginEnvironmentPullRequestActionTransaction,
  beginEnvironmentUpdateTransaction,
  completeEnvironmentNameUpdateTransaction,
  completeEnvironmentUpdateTransaction,
  rollbackEnvironmentNameUpdateTransaction,
  rollbackEnvironmentPullRequestActionTransaction,
  rollbackEnvironmentUpdateTransaction,
} from "./environment-workspace-cache-owner";

vi.mock("@/lib/sdk", () => ({
  sdk: { environments: { get: vi.fn() } },
}));

function makeQueryClient() {
  return createAppQueryClient({
    defaultOptions: {
      queries: {
        gcTime: Infinity,
        retry: false,
      },
    },
    showMutationErrorToasts: false,
  });
}

function makeTestEnvironment(name: string | null) {
  return makeEnvironment({
    baseBranch: null,
    branchName: "main",
    createdAt: 1000,
    hostId: "host_1",
    id: "env_1",
    name,
    path: "/tmp/project",
    projectId: "proj_1",
    updatedAt: 2000,
  });
}

function seedEnvironmentName(
  queryClient: ReturnType<typeof makeQueryClient>,
  name: string | null,
) {
  queryClient.setQueryData(
    environmentQueryKey("env_1"),
    makeTestEnvironment(name),
  );
  queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          id: "proj_1",
          name: "Project",
          threads: [
            makeThreadListEntry({
              environmentId: "env_1",
              environmentName: name,
              id: "thr_1",
              projectId: "proj_1",
            }),
          ],
        }),
      ],
    }),
  );
}

function readEnvironmentNames(queryClient: ReturnType<typeof makeQueryClient>) {
  const environment = queryClient.getQueryData<
    ReturnType<typeof makeTestEnvironment>
  >(environmentQueryKey("env_1"));

  const sidebar = queryClient.getQueryData<
    ReturnType<typeof makeSidebarBootstrapResponse>
  >(sidebarNavigationQueryKey());

  return {
    environment: environment?.name,
    sidebar: sidebar?.projects[0]?.threads[0]?.environmentName,
  };
}

describe("environment name update transaction", () => {
  it.each([
    { label: "rename", name: "Renamed environment" },
    { label: "clear", name: null },
  ])("optimistically applies and rolls back a $label", async ({ name }) => {
    const queryClient = makeQueryClient();
    seedEnvironmentName(queryClient, "Original environment");

    const transaction = await beginEnvironmentNameUpdateTransaction({
      environmentId: "env_1",
      name,
      queryClient,
    });

    expect(readEnvironmentNames(queryClient)).toEqual({
      environment: name,
      sidebar: name,
    });

    rollbackEnvironmentNameUpdateTransaction({ queryClient, transaction });

    expect(readEnvironmentNames(queryClient)).toEqual({
      environment: "Original environment",
      sidebar: "Original environment",
    });
  });

  it("does not overwrite a newer authoritative value during rollback", async () => {
    const queryClient = makeQueryClient();
    seedEnvironmentName(queryClient, "Original environment");

    const transaction = await beginEnvironmentNameUpdateTransaction({
      environmentId: "env_1",
      name: "Optimistic environment",
      queryClient,
    });

    applyEnvironmentUpdateResult({
      environment: makeTestEnvironment("Newer environment"),
      queryClient,
    });

    rollbackEnvironmentNameUpdateTransaction({ queryClient, transaction });

    expect(readEnvironmentNames(queryClient)).toEqual({
      environment: "Newer environment",
      sidebar: "Newer environment",
    });
  });

  it("does not let an older success overwrite a newer optimistic rename", async () => {
    const queryClient = makeQueryClient();
    seedEnvironmentName(queryClient, "Original environment");

    const older = await beginEnvironmentNameUpdateTransaction({
      environmentId: "env_1",
      name: "Older rename",
      queryClient,
    });

    const newer = await beginEnvironmentNameUpdateTransaction({
      environmentId: "env_1",
      name: "Newer rename",
      queryClient,
    });

    completeEnvironmentNameUpdateTransaction({
      environment: makeTestEnvironment("Older rename"),
      queryClient,
      transaction: older,
    });

    expect(readEnvironmentNames(queryClient)).toEqual({
      environment: "Newer rename",
      sidebar: "Newer rename",
    });

    completeEnvironmentNameUpdateTransaction({
      environment: makeTestEnvironment("Newer rename"),
      queryClient,
      transaction: newer,
    });
    expect(readEnvironmentNames(queryClient)).toEqual({
      environment: "Newer rename",
      sidebar: "Newer rename",
    });
  });
});

describe("applyEnvironmentUpdateResult", () => {
  it("invalidates cached thread search rows that render environment metadata", () => {
    const queryClient = makeQueryClient();

    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "renamed",
    });

    queryClient.setQueryData(threadSearchKey, {
      active: { results: [], total: 0 },
      archived: { results: [], total: 0 },
    });

    applyEnvironmentUpdateResult({
      environment: makeTestEnvironment("Renamed environment"),
      queryClient,
    });

    expect(queryClient.getQueryState(threadSearchKey)?.isInvalidated).toBe(
      true,
    );
  });

  it("keeps a rename result when an older environment fetch lands later", async () => {
    const queryClient = makeQueryClient();
    const original = makeTestEnvironment("Original environment");
    let resolveStaleFetch: (environment: Environment) => void = () => {};

    vi.mocked(sdk.environments.get).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStaleFetch = resolve;
      }),
    );

    const observer = new QueryObserver(
      queryClient,
      environmentQueryOptions("env_1"),
    );

    const unsubscribe = observer.subscribe(() => {});

    try {
      const renamed = {
        ...makeTestEnvironment("Renamed environment"),
        updatedAt: original.updatedAt + 1,
      };

      applyEnvironmentUpdateResult({ environment: renamed, queryClient });
      resolveStaleFetch(original);
      await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(queryClient.getQueryData(environmentQueryKey("env_1"))).toEqual(
        renamed,
      );
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it("keeps a newer cached environment over an older rename result", () => {
    const queryClient = makeQueryClient();
    const renamed = makeTestEnvironment("Renamed environment");

    const newer = {
      ...makeTestEnvironment("Renamed environment"),
      status: "error" as const,
      updatedAt: renamed.updatedAt + 1,
    };

    queryClient.setQueryData(environmentQueryKey("env_1"), newer);
    applyEnvironmentUpdateResult({ environment: renamed, queryClient });
    expect(queryClient.getQueryData(environmentQueryKey("env_1"))).toEqual(
      newer,
    );
  });
});

describe("environment merge base and pull request transactions", () => {
  it("optimistically updates mergeBaseBranch and rolls back on failure", () => {
    const queryClient = makeQueryClient();
    const initial = makeTestEnvironment("Main");
    queryClient.setQueryData(environmentQueryKey("env_1"), initial);

    const transaction = beginEnvironmentUpdateTransaction({
      environmentId: "env_1",
      mergeBaseBranch: "release",
      queryClient,
    });

    expect(
      queryClient.getQueryData<Environment>(environmentQueryKey("env_1"))
        ?.mergeBaseBranch,
    ).toBe("release");

    rollbackEnvironmentUpdateTransaction({ queryClient, transaction });
    expect(
      queryClient.getQueryData<Environment>(environmentQueryKey("env_1"))
        ?.mergeBaseBranch,
    ).toBeNull();

    const tx2 = beginEnvironmentUpdateTransaction({
      environmentId: "env_1",
      mergeBaseBranch: "release",
      queryClient,
    });

    completeEnvironmentUpdateTransaction({
      environment: { ...initial, mergeBaseBranch: "release", updatedAt: 3000 },
      queryClient,
      transaction: tx2,
    });
    expect(
      queryClient.getQueryData<Environment>(environmentQueryKey("env_1"))
        ?.mergeBaseBranch,
    ).toBe("release");
  });

  it("optimistically toggles pull request draft/ready state and rolls back on failure", () => {
    const queryClient = makeQueryClient();

    const initialPr = {
      outcome: "available" as const,
      pullRequest: {
        number: 42,
        title: "Test PR",
        state: "draft" as const,
        url: "https://github.com/acme/app/pull/42",
        baseRefName: "main",
        headRefName: "feat",
        updatedAt: "2026-01-01T00:00:00Z",
        autoMerge: false,
        inMergeQueue: false,
        checks: { state: "passing" as const },
        review: { state: "approved" as const },
        mergeability: { state: "mergeable" as const },
        attention: "draft" as const,
      },
    };

    queryClient.setQueryData(
      environmentPullRequestQueryKey("env_1"),
      initialPr,
    );

    const readyTx = beginEnvironmentPullRequestActionTransaction({
      action: "pull_request_ready",
      environmentId: "env_1",
      queryClient,
    });

    expect(
      queryClient.getQueryData(environmentPullRequestQueryKey("env_1")),
    ).toMatchObject({
      outcome: "available",
      pullRequest: {
        state: "open",
        attention: "ready_to_merge",
      },
    });

    rollbackEnvironmentPullRequestActionTransaction({
      queryClient,
      transaction: readyTx,
    });
    expect(
      queryClient.getQueryData(environmentPullRequestQueryKey("env_1")),
    ).toEqual(initialPr);

    const readyTx2 = beginEnvironmentPullRequestActionTransaction({
      action: "pull_request_ready",
      environmentId: "env_1",
      queryClient,
    });

    expect(readyTx2.optimisticState).toBe("open");

    const draftTx = beginEnvironmentPullRequestActionTransaction({
      action: "pull_request_draft",
      environmentId: "env_1",
      queryClient,
    });

    expect(
      queryClient.getQueryData(environmentPullRequestQueryKey("env_1")),
    ).toMatchObject({
      outcome: "available",
      pullRequest: {
        state: "draft",
        attention: "draft",
      },
    });
    expect(draftTx.optimisticState).toBe("draft");
  });
});
