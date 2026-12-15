import type {
  PluginCatalogResolvedSource,
  PluginInstallJob,
} from "@omnyo/server-contract";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  applyPluginInstallJob,
  beginCancelPluginInstallJobTransaction,
  rollbackPluginInstallJobTransaction,
} from "../cache-owners/plugin-cache-owner";
import { createPluginsClient } from "./plugin-client";
import { pluginInstallJobsQueryKey } from "./query-keys";

type FetchLike = typeof fetch;

export type ActivePluginInstallJob = Extract<
  PluginInstallJob,
  { state: "queued" | "running" | "cancelling" }
>;

export function isActivePluginInstallJob(
  job: PluginInstallJob,
): job is ActivePluginInstallJob {
  return (
    job.state === "queued" ||
    job.state === "running" ||
    job.state === "cancelling"
  );
}

const pluginInstallJobsQueryOptions = queryOptions({
  queryKey: pluginInstallJobsQueryKey(),
  queryFn: () => createPluginsClient(fetch).installJobs.list(),
  staleTime: 5 * 60_000,
});

export function usePluginInstallJobs() {
  return useQuery(pluginInstallJobsQueryOptions);
}

export function startPluginInstall(
  fetchImpl: FetchLike,
  source: string,
): Promise<PluginInstallJob> {
  return createPluginsClient(fetchImpl).startInstall({ source });
}

export function startCatalogPluginInstall(
  fetchImpl: FetchLike,
  args: {
    entryId: string;
    marketplace?: string;
    confirmedSource?: PluginCatalogResolvedSource;
  },
): Promise<PluginInstallJob> {
  return createPluginsClient(fetchImpl).catalog.startInstall(args);
}

export function useCancelPluginInstallJob() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (jobId: string) =>
      createPluginsClient(fetch).installJobs.cancel({ jobId }),
    onMutate: (jobId) =>
      beginCancelPluginInstallJobTransaction({ queryClient, jobId }),
    onError: (_error, _jobId, transaction) => {
      rollbackPluginInstallJobTransaction({ queryClient, transaction });
    },
    onSuccess: (job) => applyPluginInstallJob({ queryClient, job }),
  });
}

type CatalogTarget = { marketplace: string; entryId: string };

export function catalogEntryInstallJob(
  jobs: readonly PluginInstallJob[] | undefined,
  entry: CatalogTarget,
): ActivePluginInstallJob | null {
  return (
    jobs?.find(
      (job): job is ActivePluginInstallJob =>
        isActivePluginInstallJob(job) &&
        job.target.kind === "catalog" &&
        job.target.marketplace === entry.marketplace &&
        job.target.entryId === entry.entryId,
    ) ?? null
  );
}

export function useCatalogEntryInstallJob(
  entry: CatalogTarget,
): ActivePluginInstallJob | null {
  const { data } = useQuery({
    ...pluginInstallJobsQueryOptions,
    select: (jobs) => catalogEntryInstallJob(jobs, entry),
  });

  return data ?? null;
}

export function usePluginInstallJob(jobId: string | null) {
  const { data } = useQuery({
    ...pluginInstallJobsQueryOptions,
    enabled: jobId !== null,
    select: (jobs) => jobs.find((job) => job.id === jobId) ?? null,
  });

  return data ?? null;
}
