import { createContext, useContext } from "react";
import { PERSONAL_PROJECT_ID, type ThreadListEntry } from "@omnyo/domain";
import { getMessageLinkPath } from "@omnyo/client-core";
import { getThreadRoutePath } from "@/lib/route-paths";

export type ThreadTitleMentionThread = Pick<
  ThreadListEntry,
  "id" | "projectId" | "title" | "titleFallback"
>;

export const MessageRepositoriesContext = createContext<
  ReadonlyMap<string, string>
>(new Map());

export interface ThreadTitleMentionResources {
  repositoryByProjectId?: ReadonlyMap<string, string>;
  sectionNamesById: ReadonlyMap<string, string>;
  projectNamesById: ReadonlyMap<string, string>;
  threadById: ReadonlyMap<string, ThreadTitleMentionThread>;
}

export const EMPTY_TITLE_MENTION_RESOURCES: ThreadTitleMentionResources = {
  sectionNamesById: new Map(),
  projectNamesById: new Map(),
  threadById: new Map(),
};

export const ThreadTitleMentionResourcesContext =
  createContext<ThreadTitleMentionResources>(EMPTY_TITLE_MENTION_RESOURCES);

export function useThreadTitleMentionResources(): ThreadTitleMentionResources {
  return useContext(ThreadTitleMentionResourcesContext);
}

export interface ThreadTitleMentionResourcesRef {
  readonly current: ThreadTitleMentionResources;
}

export const ThreadTitleMentionResourcesRefContext =
  createContext<ThreadTitleMentionResourcesRef>({
    current: EMPTY_TITLE_MENTION_RESOURCES,
  });

export function useThreadTitleMentionResourcesRef(): ThreadTitleMentionResourcesRef {
  return useContext(ThreadTitleMentionResourcesRefContext);
}

export function useThreadRoutePath(): (
  threadId: string,
  projectId: string | undefined,
  messageSeq: number | null,
) => string {
  const { threadById } = useThreadTitleMentionResources();

  return (threadId, projectId, messageSeq) => {
    const resolvedProjectId =
      projectId ?? threadById.get(threadId)?.projectId ?? PERSONAL_PROJECT_ID;

    return messageSeq === null
      ? getThreadRoutePath({ projectId: resolvedProjectId, threadId })
      : getMessageLinkPath({
          projectId: resolvedProjectId,
          threadId,
          seq: messageSeq,
        });
  };
}
