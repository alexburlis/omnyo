import { QueryClient } from "@tanstack/react-query";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  hostQueryKey,
  hostsQueryKey,
  sidebarNavigationQueryKey,
} from "../queries/query-keys";
import {
  applyHostUpdateResult,
  beginHostRemoveTransaction,
  beginHostRenameTransaction,
  beginHostUpdateTransaction,
  rollbackHostRemoveTransaction,
  rollbackHostRenameTransaction,
  rollbackHostUpdateTransaction,
} from "./host-cache-owner";

describe("host-cache-owner", () => {
  it("optimistically renames a host across lists, detail, and sidebar and rolls back cleanly", () => {
    const queryClient = new QueryClient();
    const hostA = makeHost({ id: "host_a", name: "Alpha" });
    const hostB = makeHost({ id: "host_b", name: "Beta" });

    queryClient.setQueryData(hostsQueryKey(), [hostA, hostB]);
    queryClient.setQueryData(hostsQueryKey(true), [hostA, hostB]);
    queryClient.setQueryData(hostQueryKey("host_a"), hostA);
    queryClient.setQueryData(sidebarNavigationQueryKey(), {
      ...makeSidebarBootstrapResponse(),
      hosts: [hostA, hostB],
    });

    const transaction = beginHostRenameTransaction({
      queryClient,
      hostId: "host_a",
      name: "Alpha Renamed",
    });

    expect(queryClient.getQueryData(hostsQueryKey())).toMatchObject([
      { id: "host_a", name: "Alpha Renamed" },
      { id: "host_b", name: "Beta" },
    ]);
    expect(queryClient.getQueryData(hostsQueryKey(true))).toMatchObject([
      { id: "host_a", name: "Alpha Renamed" },
      { id: "host_b", name: "Beta" },
    ]);
    expect(queryClient.getQueryData(hostQueryKey("host_a"))).toMatchObject({
      id: "host_a",
      name: "Alpha Renamed",
    });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        hosts: [
          { id: "host_a", name: "Alpha Renamed" },
          { id: "host_b", name: "Beta" },
        ],
      },
    );

    rollbackHostRenameTransaction({ queryClient, transaction });

    expect(queryClient.getQueryData(hostsQueryKey())).toMatchObject([
      { id: "host_a", name: "Alpha" },
      { id: "host_b", name: "Beta" },
    ]);
    expect(queryClient.getQueryData(hostQueryKey("host_a"))).toMatchObject({
      id: "host_a",
      name: "Alpha",
    });
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        hosts: [
          { id: "host_a", name: "Alpha" },
          { id: "host_b", name: "Beta" },
        ],
      },
    );
  });

  it("optimistically removes a host from lists, detail, and sidebar and restores at its original position on rollback", () => {
    const queryClient = new QueryClient();
    const hostA = makeHost({ id: "host_a", name: "Alpha" });
    const hostB = makeHost({ id: "host_b", name: "Beta" });

    const sidebar = {
      ...makeSidebarBootstrapResponse({
        projects: [
          makeProjectWithThreadsResponse({
            id: "proj_1",
            sources: [
              {
                id: "src_a",
                projectId: "proj_1",
                hostId: "host_a",
                type: "local_path",
                path: "/a",
                isDefault: true,
                createdAt: 1,
                updatedAt: 1,
              },
              {
                id: "src_b",
                projectId: "proj_1",
                hostId: "host_b",
                type: "local_path",
                path: "/b",
                isDefault: false,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          }),
        ],
      }),
      hosts: [hostA, hostB],
    };

    queryClient.setQueryData(hostsQueryKey(), [hostA, hostB]);
    queryClient.setQueryData(hostsQueryKey(true), [hostA, hostB]);
    queryClient.setQueryData(hostQueryKey("host_a"), hostA);
    queryClient.setQueryData(sidebarNavigationQueryKey(), sidebar);

    const transaction = beginHostRemoveTransaction({
      queryClient,
      hostId: "host_a",
    });

    expect(queryClient.getQueryData(hostsQueryKey())).toEqual([hostB]);
    expect(queryClient.getQueryData(hostsQueryKey(true))).toEqual([hostB]);
    expect(queryClient.getQueryData(hostQueryKey("host_a"))).toBeUndefined();
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toMatchObject(
      {
        hosts: [hostB],
        projects: [
          {
            id: "proj_1",
            sources: [expect.objectContaining({ id: "src_b" })],
          },
        ],
      },
    );

    rollbackHostRemoveTransaction({ queryClient, transaction });

    expect(queryClient.getQueryData(hostsQueryKey())).toEqual([hostA, hostB]);
    expect(queryClient.getQueryData(hostsQueryKey(true))).toEqual([
      hostA,
      hostB,
    ]);
    expect(queryClient.getQueryData(hostQueryKey("host_a"))).toEqual(hostA);
    expect(queryClient.getQueryData(sidebarNavigationQueryKey())).toEqual(
      sidebar,
    );
  });

  it("updates host fields optimistically and rolls back only failed fields", () => {
    const queryClient = new QueryClient();

    const hostA = makeHost({
      id: "host_a",
      name: "Alpha",
      availability: "available",
      maxPermissionMode: "full",
    });

    queryClient.setQueryData(hostsQueryKey(), [hostA]);
    queryClient.setQueryData(hostQueryKey("host_a"), hostA);

    const availabilityTx = beginHostUpdateTransaction({
      queryClient,
      hostId: "host_a",
      patch: { availability: "away" },
    });

    const permissionTx = beginHostUpdateTransaction({
      queryClient,
      hostId: "host_a",
      patch: { maxPermissionMode: "accept-edits" },
    });

    expect(queryClient.getQueryData(hostQueryKey("host_a"))).toMatchObject({
      availability: "away",
      maxPermissionMode: "accept-edits",
    });

    rollbackHostUpdateTransaction({ queryClient, transaction: availabilityTx });

    expect(queryClient.getQueryData(hostQueryKey("host_a"))).toMatchObject({
      availability: "available",
      maxPermissionMode: "accept-edits",
    });
    expect(queryClient.getQueryData(hostsQueryKey())).toMatchObject([
      {
        id: "host_a",
        availability: "available",
        maxPermissionMode: "accept-edits",
      },
    ]);

    const authoritative = makeHost({
      id: "host_a",
      name: "Alpha",
      availability: "available",
      maxPermissionMode: "accept-edits",
    });

    applyHostUpdateResult({ queryClient, host: authoritative });
    expect(queryClient.getQueryData(hostQueryKey("host_a"))).toEqual(
      authoritative,
    );
    expect(permissionTx.patch).toEqual({ maxPermissionMode: "accept-edits" });
  });
});
