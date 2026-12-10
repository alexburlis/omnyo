import { defineSplit } from "@/lib/define-split";
import type { FollowUpPromptBoxProps } from "./FollowUpPromptBox";

export const LazyFollowUpPromptBox = defineSplit<FollowUpPromptBoxProps>({
  id: "embedded-follow-up-composer",
  load: () =>
    import("./FollowUpPromptBox").then((module) => module.FollowUpPromptBox),
  loading: () => (
    <div aria-label="Loading composer" role="status" className="min-h-16" />
  ),
});
