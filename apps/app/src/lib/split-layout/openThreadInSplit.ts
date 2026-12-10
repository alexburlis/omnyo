import { getThreadRoutePath } from "@/lib/route-paths";
import {
  openPaneContentInSplit,
  type OpenPaneContentInSplitArgs,
} from "./openPaneContentInSplit";

interface OpenThreadInSplitArgs {
  store: OpenPaneContentInSplitArgs["store"];
  navigate: (
    route: string,
    options?: { replace?: boolean; state?: Record<string, unknown> },
  ) => void;
  projectId: string;
  threadId: string;
  isCompact: boolean;
  state?: Record<string, unknown>;
}

export function openThreadInSplit({
  store,
  navigate,
  projectId,
  threadId,
  isCompact,
  state,
}: OpenThreadInSplitArgs): void {
  openPaneContentInSplit({
    store,
    navigate,
    content: { kind: "thread", projectId, threadId },
    route: getThreadRoutePath({ projectId, threadId }),
    enabled: !isCompact,
    ...(state === undefined ? {} : { state }),
  });
}
