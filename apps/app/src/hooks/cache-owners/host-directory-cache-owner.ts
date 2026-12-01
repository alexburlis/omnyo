import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { HostDirectoryListing } from "@omnyo/server-contract";
import { hostDirectoryQueryKey } from "../queries/query-keys";
import { patchCachedQueryData } from "./cache-effect-utils";

interface InvalidateHostDirectoryListingArgs {
  queryClient: QueryClient;
  hostId: string;
  directory: string | null;
}

interface BeginHostDirectoryCreateFolderTransactionArgs {
  currentPath: string | null;
  hostId: string;
  name: string;
  parent: string;
  path: string;
  queryClient: QueryClient;
}

interface DirectoryInsertionRecord {
  didInsert: boolean;
  queryKey: QueryKey;
}

export interface HostDirectoryCreateFolderTransaction {
  entries: DirectoryInsertionRecord[];
  newFolderKey: QueryKey;
  path: string;
  seededNewListing: boolean;
}

interface RollbackHostDirectoryCreateFolderTransactionArgs {
  queryClient: QueryClient;
  transaction: HostDirectoryCreateFolderTransaction | undefined;
}

interface CompleteHostDirectoryCreateFolderTransactionArgs {
  currentPath: string | null;
  hostId: string;
  parent: string;
  path: string;
  queryClient: QueryClient;
}

function insertDirectoryEntrySorted(
  entries: HostDirectoryListing["entries"],
  name: string,
  path: string,
): HostDirectoryListing["entries"] {
  const newEntry: HostDirectoryListing["entries"][number] = {
    kind: "directory",
    name,
    path,
  };

  const directories = entries.filter((entry) => entry.kind === "directory");
  const files = entries.filter((entry) => entry.kind !== "directory");

  directories.push(newEntry);
  directories.sort((a, b) => a.name.localeCompare(b.name));

  return [...directories, ...files];
}

export function beginHostDirectoryCreateFolderTransaction({
  currentPath,
  hostId,
  name,
  parent,
  path,
  queryClient,
}: BeginHostDirectoryCreateFolderTransactionArgs): HostDirectoryCreateFolderTransaction {
  const directoryKeys = [...new Set([parent, currentPath])].map((directory) =>
    hostDirectoryQueryKey(hostId, directory),
  );

  for (const queryKey of directoryKeys) {
    void queryClient.cancelQueries({ queryKey });
  }

  const newFolderKey = hostDirectoryQueryKey(hostId, path);
  void queryClient.cancelQueries({ queryKey: newFolderKey });

  const entries: DirectoryInsertionRecord[] = [];

  for (const queryKey of directoryKeys) {
    const currentListing =
      queryClient.getQueryData<HostDirectoryListing>(queryKey);

    if (
      currentListing === undefined ||
      currentListing.entries.some((entry) => entry.path === path)
    ) {
      entries.push({ queryKey, didInsert: false });
      continue;
    }

    patchCachedQueryData<HostDirectoryListing>(
      queryClient,
      queryKey,
      (listing) =>
        listing
          ? {
              ...listing,
              entries: insertDirectoryEntrySorted(listing.entries, name, path),
            }
          : listing,
    );
    entries.push({ queryKey, didInsert: true });
  }

  const existingNewListing =
    queryClient.getQueryData<HostDirectoryListing>(newFolderKey);

  const seededNewListing = existingNewListing === undefined;

  if (seededNewListing) {
    queryClient.setQueryData<HostDirectoryListing>(newFolderKey, {
      directory: path,
      parent,
      entries: [],
    });
  }

  return {
    entries,
    newFolderKey,
    path,
    seededNewListing,
  };
}

export function rollbackHostDirectoryCreateFolderTransaction({
  queryClient,
  transaction,
}: RollbackHostDirectoryCreateFolderTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  for (const record of transaction.entries) {
    if (!record.didInsert) {
      continue;
    }

    patchCachedQueryData<HostDirectoryListing>(
      queryClient,
      record.queryKey,
      (listing) =>
        listing
          ? {
              ...listing,
              entries: listing.entries.filter(
                (entry) => entry.path !== transaction.path,
              ),
            }
          : listing,
    );
  }

  if (transaction.seededNewListing) {
    queryClient.removeQueries({
      queryKey: transaction.newFolderKey,
      exact: true,
    });
  }
}

export function completeHostDirectoryCreateFolderTransaction({
  currentPath,
  hostId,
  parent,
  path,
  queryClient,
}: CompleteHostDirectoryCreateFolderTransactionArgs): Promise<void[]> {
  return Promise.all(
    [...new Set([parent, currentPath, path])].map((directory) =>
      invalidateHostDirectoryListing({ queryClient, hostId, directory }),
    ),
  );
}

export function invalidateHostDirectoryListing({
  queryClient,
  hostId,
  directory,
}: InvalidateHostDirectoryListingArgs): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: hostDirectoryQueryKey(hostId, directory),
    refetchType: "none",
  });
}
