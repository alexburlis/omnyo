import { useCallback, useMemo, useState } from "react";
import type { TypeaheadConfig } from "@/components/promptbox/PromptBoxInternal";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import type { PromptBoxAction } from "@/components/promptbox/PromptBoxActionsMenu";
import type { ProviderComposerAction } from "@omnyo/domain";
import type { ProviderCommand } from "@omnyo/server-contract";
import { buildProviderPromptActionProps } from "@omnyo/client-core";
import { useCommandSuggestions } from "@/hooks/useCommandSuggestions";
import { usePromptMentions } from "@/hooks/usePromptMentions";

interface UseComposerTypeaheadArgs {
  enabled?: boolean;
  projectId: string;
  mentionsProjectId?: string | null;
  providerId: string;
  commandScope?: "new-thread" | "thread";
  environmentId: string | null;
  hostId?: string | null;
  currentThreadId?: string;
  threadStorageThreadId?: string;
  selectedProviderComposerActions:
    | readonly ProviderComposerAction[]
    | undefined;
  threadProviderCommands?: readonly ProviderCommand[] | null;
  resolveMentionLink: PromptMentionLinkResolver;
}

interface UseComposerTypeaheadResult {
  typeaheadConfig: TypeaheadConfig;
  promptActions: readonly PromptBoxAction[];
}

export function useComposerTypeahead({
  enabled = true,
  projectId,
  mentionsProjectId,
  providerId,
  commandScope = "thread",
  environmentId,
  hostId,
  currentThreadId,
  threadStorageThreadId,
  selectedProviderComposerActions,
  threadProviderCommands,
  resolveMentionLink,
}: UseComposerTypeaheadArgs): UseComposerTypeaheadResult {
  const promptMentions = usePromptMentions(
    mentionsProjectId === null ? undefined : (mentionsProjectId ?? projectId),
    {
      enabled,
      ...(currentThreadId !== undefined ? { currentThreadId } : {}),
      environmentId,
      ...(hostId !== undefined ? { hostId } : {}),
      ...(threadStorageThreadId !== undefined
        ? { threadStorageThreadId }
        : currentThreadId !== undefined
          ? { threadStorageThreadId: currentThreadId }
          : {}),
    },
  );

  const [commandState, setCommandState] = useState<{
    query: string | null;
    trigger: import("@omnyo/domain").PromptMentionCommandTrigger | null;
  }>({ query: null, trigger: null });

  const setCommandQuery = useCallback(
    (
      query: string | null,
      trigger: import("@omnyo/domain").PromptMentionCommandTrigger | null,
    ) => {
      setCommandState((prev) =>
        prev.query === query && prev.trigger === trigger
          ? prev
          : { query, trigger },
      );
    },
    [],
  );

  const providerPromptActions = useMemo(
    () => buildProviderPromptActionProps(selectedProviderComposerActions ?? []),
    [selectedProviderComposerActions],
  );

  const { promptActions } = providerPromptActions;

  const commandSuggestions = useCommandSuggestions({
    enabled,
    projectId,
    providerId,
    commandScope,
    skillsTriggers: providerPromptActions.skillsTriggers,
    activeTrigger: commandState.trigger,
    promptActions,
    threadProviderCommands: threadProviderCommands ?? null,
    environmentId,
    ...(hostId !== undefined ? { hostId } : {}),
    query: commandState.query,
  });

  const typeaheadConfig = useMemo<TypeaheadConfig>(
    () => ({
      providerId,
      skillCatalog: commandSuggestions.skillCatalog,
      mention: {
        triggers: promptMentions.triggers,
        results: promptMentions.results,
        isLoading: promptMentions.isLoading,
        isRefreshing: promptMentions.isRefreshing,
        isError: promptMentions.isError,
        errorMessage: promptMentions.errorMessage,
        onQueryChange: promptMentions.setQuery,
        resolveLink: resolveMentionLink,
      },
      command: {
        resolver: commandSuggestions.resolver,
        triggers: commandSuggestions.triggers,
        suggestions: commandSuggestions.suggestions,
        isLoading: commandSuggestions.isLoading,
        isUpdating: commandSuggestions.isUpdating,
        isError: commandSuggestions.isError,
        errorMessage: commandSuggestions.errorMessage,
        hasMore: commandSuggestions.hasMore,
        isLoadingMore: commandSuggestions.isLoadingMore,
        loadMore: commandSuggestions.loadMore,
        onQueryChange: setCommandQuery,
      },
    }),
    [
      providerId,
      commandSuggestions.resolver,
      commandSuggestions.skillCatalog,
      commandSuggestions.hasMore,
      commandSuggestions.isError,
      commandSuggestions.errorMessage,
      commandSuggestions.isLoading,
      commandSuggestions.isUpdating,
      commandSuggestions.isLoadingMore,
      commandSuggestions.loadMore,
      commandSuggestions.suggestions,
      commandSuggestions.triggers,
      promptMentions.errorMessage,
      promptMentions.isError,
      promptMentions.isLoading,
      promptMentions.isRefreshing,
      promptMentions.setQuery,
      promptMentions.results,
      promptMentions.triggers,
      resolveMentionLink,
      setCommandQuery,
    ],
  );

  return { typeaheadConfig, promptActions };
}
