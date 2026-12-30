import { useEffect, useMemo, useState } from "react";
import { whenForegroundThreadIdle } from "@/lib/foreground-thread-priority";
import type { PromptMentionCommandTrigger } from "@omnyo/domain";
import type { ProviderCommand } from "@omnyo/server-contract";
import {
  filterCommandSuggestions,
  toProviderCommandSuggestion,
  type ProviderCommandSuggestion,
} from "@omnyo/client-core";
import { sdk } from "@/lib/sdk";
import { formatErrorForDisplay } from "@/lib/http-error";
import { useProjectCommandCatalog } from "./queries/project-queries";
import { useSystemConfig } from "./queries/system-queries";

interface UseCommandSuggestionsArgs {
  enabled?: boolean;
  projectId: string | undefined;
  providerId: string | undefined;
  commandScope: "new-thread" | "thread";
  skillsTriggers: readonly PromptMentionCommandTrigger[];
  activeTrigger: PromptMentionCommandTrigger | null;
  promptActions?: readonly CommandSuggestionPromptAction[];
  threadProviderCommands?: readonly ProviderCommand[] | null;
  environmentId: string | null;
  hostId?: string | null;
  query: string | null;
}

export interface SkillResolver {
  key: string;
  verify: (
    name: string,
    selectedId?: string,
  ) => Promise<ProviderCommandSuggestion[]>;
  retry: () => Promise<void>;
  notice: string | null;
  offline: readonly { name: string; label: string }[];
}

interface UseCommandSuggestionsResult {
  resolver: SkillResolver | undefined;
  triggers: readonly PromptMentionCommandTrigger[];
  suggestions: ProviderCommandSuggestion[];
  skillCatalog: readonly ProviderCommandSuggestion[];
  isLoading: boolean;
  isError: boolean;
  errorMessage: string | null;
  isUpdating: boolean;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMore: () => void;
}

interface CommandSuggestionPromptAction {
  text?: string;
  command?: {
    trigger: PromptMentionCommandTrigger;
    name: string;
    trailingText: string;
  };
}

export function promptActionCommandSuggestions({
  promptActions,
  query,
  trigger,
}: {
  promptActions: readonly CommandSuggestionPromptAction[] | undefined;
  query: string;
  trigger: PromptMentionCommandTrigger | null;
}): ProviderCommandSuggestion[] {
  if (trigger === null) {
    return [];
  }

  return filterCommandSuggestions(
    (promptActions ?? []).flatMap((action): ProviderCommandSuggestion[] => {
      if (!action.command || action.command.trigger !== trigger) {
        return [];
      }

      return [
        {
          kind: "command",
          name: action.command.name,
          source: "command",
          origin: "user",
          description:
            action.command.name === "goal" && trigger === "/"
              ? "Type your objective after /goal"
              : null,
          argumentHint: null,
        },
      ];
    }),
    query,
  );
}

export function threadProviderCommandSuggestions({
  commands,
  query,
  trigger,
}: {
  commands: readonly ProviderCommand[] | null | undefined;
  query: string;
  trigger: PromptMentionCommandTrigger | null;
}): ProviderCommandSuggestion[] {
  if (trigger !== "/") {
    return [];
  }

  return filterCommandSuggestions(
    (commands ?? []).map(toProviderCommandSuggestion),
    query,
  );
}

function mergeCommandSuggestions(
  preferred: readonly ProviderCommandSuggestion[],
  fallback: readonly ProviderCommandSuggestion[],
): ProviderCommandSuggestion[] {
  const suggestions: ProviderCommandSuggestion[] = [];
  const seen = new Set<string>();

  for (const suggestion of [...preferred, ...fallback]) {
    const key = `${suggestion.source}:${suggestion.name}`;

    if (seen.has(key)) {
      if (suggestion.skillChoices?.length) {
        const index = suggestions.findIndex(
          (item) =>
            item.name === suggestion.name && item.source === suggestion.source,
        );

        if (index !== -1) suggestions[index] = suggestion;
      }

      continue;
    }

    seen.add(key);
    suggestions.push(suggestion);
  }

  return suggestions;
}

export function useCommandSuggestions(
  args: UseCommandSuggestionsArgs,
): UseCommandSuggestionsResult {
  const trigger = args.activeTrigger;

  const isActive =
    args.projectId !== undefined &&
    args.providerId !== undefined &&
    trigger !== null &&
    args.skillsTriggers.includes(trigger) &&
    args.query !== null;

  const trimmedQuery = args.query?.trim() ?? "";

  const promptActionSuggestions = useMemo(
    () =>
      isActive
        ? promptActionCommandSuggestions({
            promptActions: args.promptActions,
            query: trimmedQuery.toLowerCase(),
            trigger,
          })
        : [],
    [args.promptActions, isActive, trigger, trimmedQuery],
  );

  const [idleReady, setIdleReady] = useState(false);

  const catalogEnabled =
    (args.enabled ?? true) &&
    args.projectId !== undefined &&
    args.providerId !== undefined &&
    args.skillsTriggers.length > 0;

  useEffect(() => {
    if (!catalogEnabled || isActive || idleReady) return;

    let cancelled = false;
    let idleId: number | null = null;
    let timerId: number | null = null;

    void whenForegroundThreadIdle().then(() => {
      if (cancelled) return;

      if (
        typeof window !== "undefined" &&
        typeof window.requestIdleCallback === "function"
      ) {
        idleId = window.requestIdleCallback(
          () => {
            if (!cancelled) setIdleReady(true);
          },
          { timeout: 1_500 },
        );

        return;
      }

      timerId = window.setTimeout(() => {
        if (!cancelled) setIdleReady(true);
      }, 500);
    });

    return () => {
      cancelled = true;

      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }

      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [catalogEnabled, isActive, idleReady]);

  const systemConfigQuery = useSystemConfig({ enabled: catalogEnabled });

  const commandsQuery = useProjectCommandCatalog(
    {
      projectId: args.projectId,
      providerId: args.providerId,
      environmentId: args.environmentId,
      hostId: args.hostId ?? null,
    },
    {
      enabled: catalogEnabled && (isActive || idleReady),
    },
  );

  const catalogSuggestions = useMemo(
    () =>
      (
        commandsQuery.data?.commands ??
        (args.providerId === undefined
          ? []
          : (systemConfigQuery.data?.commandDefaultsByProvider[
              args.providerId
            ] ?? []))
      ).map(toProviderCommandSuggestion),
    [
      args.providerId,
      commandsQuery.data?.commands,
      systemConfigQuery.data?.commandDefaultsByProvider,
    ],
  );

  const skillCatalog = useMemo(
    () =>
      mergeCommandSuggestions(
        (args.threadProviderCommands ?? [])
          .filter((item) => item.source === "skill")
          .map(toProviderCommandSuggestion),
        catalogSuggestions.filter((item) => item.source === "skill"),
      ),
    [args.threadProviderCommands, catalogSuggestions],
  );

  const suggestions = useMemo<ProviderCommandSuggestion[]>(() => {
    if (!isActive) {
      return [];
    }

    const discoveredSuggestions = filterCommandSuggestions(
      catalogSuggestions.filter(
        (suggestion) =>
          (trigger !== "$" || suggestion.source === "skill") &&
          (args.commandScope === "thread" ||
            suggestion.source !== "command" ||
            suggestion.origin !== "builtin" ||
            suggestion.name !== "compact"),
      ),
      trimmedQuery,
    );

    return mergeCommandSuggestions(
      mergeCommandSuggestions(
        promptActionSuggestions,
        threadProviderCommandSuggestions({
          commands: args.threadProviderCommands,
          query: trimmedQuery,
          trigger,
        }),
      ),
      discoveredSuggestions,
    );
  }, [
    args.threadProviderCommands,
    catalogSuggestions,
    args.commandScope,
    trigger,
    isActive,
    promptActionSuggestions,
    trimmedQuery,
  ]);

  const { refetch } = commandsQuery;
  const status = commandsQuery.data?.skillStatus;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!isActive || !status?.offline.length) return;
    const time = Date.now();

    const expiry = Math.min(
      ...status.offline
        .filter((h) => h.expiresAt > time)
        .map((h) => h.expiresAt),
    );

    if (
      now < time &&
      status.offline.some((h) => h.expiresAt <= time && h.expiresAt > now)
    )
      setNow(time);

    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), expiry - time + 1);

    return () => clearTimeout(timer);
  }, [isActive, now, status]);

  const resolver = useMemo<SkillResolver | undefined>(() => {
    if (!args.projectId || !args.providerId) return undefined;
    const projectId = args.projectId;
    const provider = args.providerId;
    const environmentId = args.environmentId;

    const route = {
      projectId,
      provider,
      ...(environmentId
        ? { environmentId }
        : args.hostId
          ? { hostId: args.hostId }
          : {}),
    };

    const offline =
      status?.offline.filter(
        (h) => h.expiresAt > now && h.name.includes(trimmedQuery.toLowerCase()),
      ) ?? [];

    const first = offline[0];

    const label =
      first && offline.every((h) => h.label === first.label)
        ? first.label + " is offline"
        : "Machines offline";

    const targetOffline =
      commandsQuery.data?.state === "failed" &&
      commandsQuery.data.error.code === "host_unavailable";

    const notice =
      targetOffline && status
        ? "Target machine offline"
        : first
          ? label +
            " · " +
            offline.length +
            " saved " +
            (offline.length === 1 ? "match" : "matches")
          : commandsQuery.data?.state === "failed" && status
            ? "Project skills unavailable"
            : status?.globalUnavailable
              ? "Global skills unavailable"
              : status?.devicesIncomplete
                ? "Some machine skills unavailable"
                : null;

    return {
      key: JSON.stringify(route),
      notice,
      offline,
      retry: async () => {
        await sdk.projects.commandCatalog({ ...route, retrySkills: "1" });
        await refetch();
      },
      verify: async (name, selectedId) => {
        const result = await sdk.projects.commandCatalog({
          ...route,
          verifySkill: name,
          ...(selectedId ? { verifySkillId: selectedId } : {}),
        });

        const command = result.commands.find(
          (item) => item.name === name && item.source === "skill",
        );

        const choices = command?.skillChoices;

        if (!command || !choices?.length)
          throw new Error("Choose this skill again.");
        const verified: ProviderCommandSuggestion[] = [];
        const seen = new Set<string>();

        for (const choice of choices) {
          if (!choice.revision || choice.unavailable) continue;
          const semantics = choice.kind === "plugin" ? choice.id : "portable";
          const identity = semantics + choice.revision;
          verified.push({
            ...toProviderCommandSuggestion(command),
            description: choice.description,
            skillSelection: {
              version: 1,
              id: choice.id,
              label: choice.label,
              revision: choice.revision,
              ...(environmentId ? { environmentId } : {}),
            },
            equivalent: seen.has(identity),
          });
          seen.add(identity);
        }

        return verified;
      },
    };
  }, [
    args.projectId,
    args.providerId,
    args.environmentId,
    args.hostId,
    commandsQuery.data,
    refetch,
    now,
    status,
    trimmedQuery,
  ]);

  const catalogFailure =
    commandsQuery.data?.state === "failed"
      ? commandsQuery.data.error
      : commandsQuery.error;

  const hasCatalogError =
    isActive &&
    (commandsQuery.isError || commandsQuery.data?.state === "failed");

  const isError =
    hasCatalogError && suggestions.length === 0 && !resolver?.notice;

  const isPreparing =
    isActive &&
    !hasCatalogError &&
    (commandsQuery.data === undefined ||
      commandsQuery.data.state === "preparing");

  return {
    resolver,
    triggers: args.skillsTriggers,
    skillCatalog,
    suggestions,
    isLoading: false,
    isError,
    errorMessage: resolver?.notice
      ? null
      : hasCatalogError
        ? catalogFailure !== null &&
          "code" in catalogFailure &&
          catalogFailure.code === "host_unavailable"
          ? "Machine unavailable. Reconnect it to update commands."
          : formatErrorForDisplay(
              catalogFailure,
              "The command catalog did not load",
            )
        : null,
    isUpdating: !resolver?.notice && (isPreparing || !!status?.pending),
    hasMore: false,
    isLoadingMore: false,
    loadMore: () => {},
  };
}
