import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { HostDirectoryListing } from "@omnyo/server-contract";
import { hostDirectoryQueryKey } from "../queries/query-keys";
import {
  beginHostDirectoryCreateFolderTransaction,
  completeHostDirectoryCreateFolderTransaction,
  rollbackHostDirectoryCreateFolderTransaction,
} from "./host-directory-cache-owner";

describe("host directory create folder transaction", () => {
  it("optimistically inserts the new folder sorted among directories and rolls back cleanly", async () => {
    const queryClient = new QueryClient();

    const homeListing: HostDirectoryListing = {
      directory: "/home/me",
      parent: "/home",
      entries: [
        { kind: "directory", name: "zebra", path: "/home/me/zebra" },
        { kind: "file", name: "README.md", path: "/home/me/README.md" },
      ],
    };

    queryClient.setQueryData(
      hostDirectoryQueryKey("host_1", null),
      homeListing,
    );

    const transaction = beginHostDirectoryCreateFolderTransaction({
      currentPath: null,
      hostId: "host_1",
      name: "alpha",
      parent: "/home/me",
      path: "/home/me/alpha",
      queryClient,
    });

    expect(
      queryClient.getQueryData<HostDirectoryListing>(
        hostDirectoryQueryKey("host_1", null),
      )?.entries,
    ).toEqual([
      { kind: "directory", name: "alpha", path: "/home/me/alpha" },
      { kind: "directory", name: "zebra", path: "/home/me/zebra" },
      { kind: "file", name: "README.md", path: "/home/me/README.md" },
    ]);
    expect(
      queryClient.getQueryData<HostDirectoryListing>(
        hostDirectoryQueryKey("host_1", "/home/me/alpha"),
      ),
    ).toEqual({
      directory: "/home/me/alpha",
      parent: "/home/me",
      entries: [],
    });

    rollbackHostDirectoryCreateFolderTransaction({ queryClient, transaction });

    expect(
      queryClient.getQueryData<HostDirectoryListing>(
        hostDirectoryQueryKey("host_1", null),
      ),
    ).toEqual(homeListing);
    expect(
      queryClient.getQueryData(
        hostDirectoryQueryKey("host_1", "/home/me/alpha"),
      ),
    ).toBeUndefined();

    await completeHostDirectoryCreateFolderTransaction({
      currentPath: null,
      hostId: "host_1",
      parent: "/home/me",
      path: "/home/me/alpha",
      queryClient,
    });
    expect(
      queryClient.getQueryState(hostDirectoryQueryKey("host_1", null))
        ?.isInvalidated,
    ).toBe(true);
  });

  it("does not remove a pre-existing directory entry when rolling back a duplicate create", () => {
    const queryClient = new QueryClient();

    const initialListing: HostDirectoryListing = {
      directory: "/home/me",
      parent: "/home",
      entries: [
        { kind: "directory", name: "existing", path: "/home/me/existing" },
      ],
    };

    queryClient.setQueryData(
      hostDirectoryQueryKey("host_1", "/home/me"),
      initialListing,
    );

    const transaction = beginHostDirectoryCreateFolderTransaction({
      currentPath: "/home/me",
      hostId: "host_1",
      name: "existing",
      parent: "/home/me",
      path: "/home/me/existing",
      queryClient,
    });

    rollbackHostDirectoryCreateFolderTransaction({ queryClient, transaction });

    expect(
      queryClient.getQueryData<HostDirectoryListing>(
        hostDirectoryQueryKey("host_1", "/home/me"),
      )?.entries,
    ).toEqual([
      { kind: "directory", name: "existing", path: "/home/me/existing" },
    ]);
  });
});
