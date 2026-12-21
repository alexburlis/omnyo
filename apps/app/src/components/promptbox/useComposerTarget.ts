import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import type { ExperimentalImageComposerProps } from "@omnyo/plugin-sdk";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { useThread } from "@/hooks/queries/thread-queries";

export type ComposerTarget = NonNullable<
  ExperimentalImageComposerProps["target"]
>;

export function useComposerTarget(
  target: ComposerTarget,
  commandsEnabled = true,
) {
  const threadId = "threadId" in target ? target.threadId : undefined;
  const thread = useThread(threadId ?? "").data;

  const projectId =
    ("projectId" in target ? target.projectId : thread?.projectId) ??
    PERSONAL_PROJECT_ID;

  const environmentId =
    ("threadId" in target ? thread?.environmentId : target.environmentId) ??
    null;

  const enabled =
    commandsEnabled && (threadId === undefined || thread !== undefined);

  const providers = useSystemProviders(
    environmentId ? { enabled, environmentId } : { enabled },
  ).data;

  const providerId =
    "threadId" in target
      ? thread?.providerId
      : target.providerId ||
        providers?.find((p) =>
          p.composerActions?.some((action) => action.kind === "skills"),
        )?.id ||
        providers?.[0]?.id;

  const provider = providers?.find((item) => item.id === providerId);

  return { threadId, projectId, environmentId, providerId, provider };
}
