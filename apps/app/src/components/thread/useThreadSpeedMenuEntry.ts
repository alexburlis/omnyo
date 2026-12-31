import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  DEFAULT_SERVICE_TIER,
  allowsFastServiceTier,
  resolveServiceTierOptions,
  type ProviderInfo,
  type ResolvedThreadExecutionOptions,
  type ThreadListEntry,
} from "@omnyo/domain";
import { experimental_THREAD_ACTION_GROUPS } from "@omnyo/plugin-sdk";
import type {
  SidebarBootstrapResponse,
  SystemExecutionOptionsResponse,
} from "@omnyo/server-contract";
import { appToast } from "@/components/ui/app-toast";
import { useUpdateThread } from "@/hooks/mutations/thread-state-mutations";
import {
  sidebarNavigationQueryKey,
  threadDefaultExecutionOptionsQueryKey,
  threadQueryKey,
} from "@/hooks/queries/query-keys";
import {
  systemExecutionOptionsQueryOptions,
  threadModelCatalogRouting,
  useSystemConfig,
  useSystemProviders,
} from "@/hooks/queries/system-queries";
import {
  queueThreadSpeedChange,
  isThreadSpeedPending,
} from "@/hooks/useLiveThreadSpeed";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import { sdk } from "@/lib/sdk";
import {
  lookupCachedThread,
  threadEntryMapFor,
} from "@/lib/thread-cache-resolution";
import type { ThreadActionMenuEntry } from "./ThreadActionMenuItems";

const MAX_CONCURRENT_CHANGES = 4;

const speeds = [
  { id: DEFAULT_SERVICE_TIER, label: "Default" },
  { id: "fast", label: "Fast" },
  { id: "ultrafast", label: "Ultrafast" },
];

type SpeedThread = Pick<
  ThreadListEntry,
  "id" | "environmentId" | "claudeProfileBinding"
> &
  Partial<Pick<ThreadListEntry, "environmentHostId">>;

function catalogOptions(
  thread: SpeedThread,
  provider: ProviderInfo,
  selectedModel?: string,
) {
  const route = threadModelCatalogRouting(
    thread.environmentId ?? undefined,
    thread.environmentHostId ?? undefined,
    provider.capabilities.modelCatalogScope,
  );

  return systemExecutionOptionsQueryOptions({
    providerId: provider.id,
    environmentId: route.environmentId ?? null,
    hostId: route.hostId ?? null,
    claudeProfileId: thread.claudeProfileBinding?.profileId,
    selectedModel,
    writeLastKnown: false,
  });
}

function speedOptions(
  provider: ProviderInfo,
  model: string | undefined,
  catalog?: SystemExecutionOptionsResponse,
) {
  const selected =
    catalog &&
    [...catalog.models, ...catalog.selectedOnlyModels].find(
      (item) => item.model === model || item.id === model,
    );

  if (catalog && !selected) return [];

  return resolveServiceTierOptions({
    provider: catalog
      ? catalog.providers.find((item) => item.id === provider.id)
      : provider,
    model: selected,
  });
}

async function supportsSpeed(
  client: QueryClient,
  thread: SpeedThread,
  provider: ProviderInfo,
  tier: string,
) {
  // INVARIANT: Resets must work even when a model has disappeared from the catalog.
  if (tier === DEFAULT_SERVICE_TIER) return true;

  const defaults = await sdk.threads.defaultExecutionOptions({
    threadId: thread.id,
  });

  if (!defaults) return false;

  const catalog = await client.fetchQuery(
    catalogOptions(thread, provider, defaults.model),
  );

  if (catalog.modelLoadError)
    throw new Error("Could not check the chat's model.");

  return speedOptions(provider, defaults.model, catalog).some(
    (option) => option.id === tier,
  );
}

export function useThreadSpeedMenuEntry(
  threadIds: readonly string[],
  { showSelectionSize = false } = {},
): ThreadActionMenuEntry | null {
  const client = useQueryClient();
  const providers = useSystemProviders().data;
  const settings = useSystemConfig().data?.generalSettings;
  const { mutateAsync } = useUpdateThread({ showErrorToast: false });
  const ids = [...new Set(threadIds)];

  const sidebar = client.getQueryState<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  );

  const rows = threadEntryMapFor(sidebar?.data);

  // INVARIANT: An idle sidebar row with no tier has unknown speed until its details load.
  const chats = ids.flatMap((id) => {
    if (isPendingChatId(id)) return [];
    const thread = lookupCachedThread(client, id);

    if (!thread || thread.archivedAt !== null || thread.deletedAt !== null)
      return [];
    const provider = providers?.find((item) => item.id === thread.providerId);

    if (!provider?.capabilities.supportsServiceTier) return [];

    const defaults =
      client.getQueryState<ResolvedThreadExecutionOptions | null>(
        threadDefaultExecutionOptionsQueryKey(id),
      );

    const row = rows.get(id);
    const detail = client.getQueryState(threadQueryKey(id));

    const rowTier = sidebar?.isInvalidated ? undefined : row?.serviceTier;

    const cachedTier =
      detail?.data === undefined && row
        ? rowTier
        : detail?.isInvalidated
          ? undefined
          : thread.serviceTier;

    const current = isThreadSpeedPending(id)
      ? undefined
      : (rowTier ??
        cachedTier ??
        (defaults?.isInvalidated ? undefined : defaults?.data?.serviceTier));

    const model = defaults?.data?.model;

    const catalog = model
      ? (client.getQueryData(
          catalogOptions(thread, provider, model).queryKey,
        ) ?? client.getQueryData(catalogOptions(thread, provider).queryKey))
      : undefined;

    const options = allowsFastServiceTier(settings, provider.id)
      ? speedOptions(provider, model, catalog)
      : [];

    if (!options.length && current === DEFAULT_SERVICE_TIER) return [];

    return [{ thread, provider, current, options }];
  });

  if (!chats.length) return null;

  const known = new Set(chats.map((chat) => chat.current));
  const current = known.size === 1 ? chats[0]?.current : undefined;
  known.delete(undefined);

  const detail =
    known.size > 1
      ? "Mixed"
      : speeds.find((speed) => speed.id === current)?.label;

  const choices = speeds.flatMap(({ id, label }) => {
    const eligible = chats.filter(
      (chat) =>
        id === DEFAULT_SERVICE_TIER ||
        chat.options.some((option) => option.id === id),
    );

    if (!eligible.length) return [];
    const targets = eligible.filter((chat) => chat.current !== id);

    return [
      {
        id,
        label:
          eligible.length === ids.length && !showSelectionSize
            ? label
            : `${label} (${eligible.length} of ${ids.length})`,
        selected: current === id,
        disabled: targets.length === 0,
        targets,
      },
    ];
  });

  return {
    key: "omnyo--core/speed",
    group: experimental_THREAD_ACTION_GROUPS.settings,
    action: {
      label: "Speed",
      icon: "Zap",
      detail,
      choices: {
        items: choices,
        hint: "Default turns off faster speeds. Fast modes may cost more.",
      },
      run: async (value) => {
        const choice = choices.find((item) => item.id === value);

        if (!choice || choice.disabled) return;
        const tier = choice.id;
        const workers: Promise<void>[] = [];
        let changed = 0;
        let failed = 0;

        // INVARIANT: Queue every selected chat immediately so later clicks cannot overtake the batch.
        choice.targets.forEach(({ thread, provider }, index) => {
          const slot = index % MAX_CONCURRENT_CHANGES;
          const ready = workers[slot];

          const change = queueThreadSpeedChange(thread.id, async () => {
            await ready;

            if (!(await supportsSpeed(client, thread, provider, tier)))
              return undefined;
            await mutateAsync({ id: thread.id, serviceTier: tier });

            return tier;
          });

          workers[slot] = change.then(
            (result) => {
              if (result !== undefined) changed++;
            },
            (error: unknown) => {
              failed++;

              if (ids.length === 1)
                showMutationErrorToast({
                  error,
                  fallbackMessage: "Failed to change chat speed.",
                });
            },
          );
        });

        await Promise.all(workers);

        if (failed && ids.length === 1) return;
        const skipped = ids.length - changed - failed;

        const message = [
          `${changed} updated`,
          skipped && `${skipped} unchanged`,
          failed && `${failed} failed`,
        ]
          .filter(Boolean)
          .join(" · ");

        if (failed)
          appToast.error("Some chat speeds couldn’t be changed", {
            description: message,
          });
        else if (!changed)
          appToast.warning("This speed is unavailable for the selected chats.");
        else if (ids.length > 1)
          appToast.success("Chat speed", { description: message });
        else appToast.success(`Speed set to ${choice.label}`);
      },
    },
  };
}
