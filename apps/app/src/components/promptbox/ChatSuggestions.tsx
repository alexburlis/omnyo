import { useEffect, useMemo, useState, type RefObject } from "react";
import {
  useResolvedComposerPopups,
  findSkillSearchPopup,
} from "@/components/plugin/composer-slot-hooks";
import { RoomSkillPicker } from "./RoomSkillPicker";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { buildProviderPromptActionProps } from "@omnyo/client-core";
import type { ExperimentalVoiceInputTextareaProps } from "@omnyo/plugin-sdk";
import { useResolveThreadTitle } from "@/components/thread/ThreadTitleMentions";
import { useThreadMentionCandidates } from "@/hooks/queries/thread-queries";
import { useComposerTarget } from "./useComposerTarget";
import { buildThreadMentionSuggestions } from "@/hooks/threadMentionSuggestions";
import { useCommandSuggestions } from "@/hooks/useCommandSuggestions";
import { useRouteState } from "@/hooks/useRouteState";

export type ChatSuggestionsProps = NonNullable<
  ExperimentalVoiceInputTextareaProps["chatSuggestions"]
> & {
  anchor: RefObject<HTMLElement | null>;
  onInsert(text: string): void;
};

/** Room messages insert only the selected reference, without the chat title or contents. */
export function ChatSuggestions({
  token,
  onResults,
  anchor,
  onInsert,
}: ChatSuggestionsProps) {
  const { threadId, projectId } = useRouteState();

  const [phase, setPhase] = useState<"suggestions" | "finder" | "dismissed">(
    "suggestions",
  );

  const popups = useResolvedComposerPopups(
    token.startsWith("/") || token.startsWith("$")
      ? threadId
        ? "thread"
        : "new-thread"
      : null,
  );

  const finder = findSkillSearchPopup(popups);
  const query = token.slice(1);
  const links = token.startsWith("@");
  const candidates = useThreadMentionCandidates({ enabled: links });
  const resolveTitle = useResolveThreadTitle();

  const {
    projectId: project,
    environmentId,
    providerId,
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

    if (phase === "suggestions") {
      onResults({
        token,
        items,
        ...(finder ? { findSkills: () => setPhase("finder") } : {}),
      });
    } else {
      onResults({ token, items: [] });
    }
  }, [
    finder,
    phase,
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

  return phase === "finder" && finder ? (
    <RoomSkillPicker
      anchor={anchor}
      query={query}
      contribution={finder}
      projectId={project}
      threadId={threadId}
      providerId={providerId}
      onInsert={onInsert}
      onClose={() => setPhase("dismissed")}
    />
  ) : null;
}
