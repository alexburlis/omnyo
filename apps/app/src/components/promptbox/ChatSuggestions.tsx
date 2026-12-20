import { useEffect, useMemo } from "react";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { buildProviderPromptActionProps } from "@omnyo/client-core";
import type { ExperimentalVoiceInputTextareaProps } from "@omnyo/plugin-sdk";
import { useResolveThreadTitle } from "@/components/thread/ThreadTitleMentions";
import { useThreadMentionCandidates } from "@/hooks/queries/thread-queries";
import { useComposerTarget } from "./useComposerTarget";
import { buildThreadMentionSuggestions } from "@/hooks/threadMentionSuggestions";
import { useCommandSuggestions } from "@/hooks/useCommandSuggestions";
import { useRouteState } from "@/hooks/useRouteState";

type Props = NonNullable<
  ExperimentalVoiceInputTextareaProps["chatSuggestions"]
>;

/** Room messages insert only the selected reference, without the chat title or contents. */
export function ChatSuggestions({ token, onResults }: Props) {
  const { threadId, projectId } = useRouteState();
  const query = token.slice(1);
  const links = token.startsWith("@");
  const candidates = useThreadMentionCandidates({ enabled: links });
  const resolveTitle = useResolveThreadTitle();

  const {
    projectId: project,
    environmentId,
    provider,
  } = useComposerTarget(
    threadId ? { threadId } : { projectId: projectId ?? PERSONAL_PROJECT_ID },
    !links,
  );

  const triggers = useMemo(
    () =>
      buildProviderPromptActionProps(provider?.composerActions ?? [])
        .skillsTriggers,
    [provider],
  );

  const commands = useCommandSuggestions({
    enabled: !links,
    projectId: project,
    providerId: provider?.id,
    commandScope: threadId ? "thread" : "new-thread",
    environmentId,
    skillsTriggers: triggers,
    activeTrigger: links ? null : token.startsWith("$") ? "$" : "/",
    query,
  });

  useEffect(() => {
    const items = links
      ? buildThreadMentionSuggestions({
          threads: candidates.data ?? [],
          query,
          currentProjectId: project,
          currentEnvironmentId: environmentId,
          projectNamesById: new Map(),
          resolveTitle,
          limit: 8,
        }).map((item) => ({
          kind: "thread" as const,
          token: "@" + item.replacement,
          label: item.title || item.threadId,
          hint: "Chat",
        }))
      : commands.suggestions
          .filter((item) => item.source === "skill")
          .map((item) => ({
            kind: "skill" as const,
            token: token[0] + item.name,
            label: item.name,
            hint: item.description || "Skill",
          }));

    onResults({ token, items });
  }, [
    candidates.data,
    commands.suggestions,
    environmentId,
    links,
    onResults,
    project,
    query,
    resolveTitle,
    token,
  ]);

  return null;
}
