import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { TimelineReasoningExpansionProvider } from "./TimelineReasoningExpansion";
import {
  conversationRow,
  fileChangeRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";

export default { title: "thread/timeline/Worked for" };

const completedAt = Date.now() - 120_000;

const turn = {
  ...turnRow({
    threadId: "thr_activity_story",
    createdAt: completedAt - 1_286_000,
    startedAt: completedAt - 1_286_000,
    durationMs: 1_286_000,
    children: [
      fileChangeRow({
        path: "src/reader.tsx",
        diffStats: { added: 14, removed: 3 },
      }),
    ],
  }),
  activity: {
    commands: 1,
    failures: 0,
    files: 1,
    searches: 0,
    tools: 0,
    warnings: 1,
  },
};

export function QuietReceipt() {
  return (
    <div className="w-full max-w-[836px] p-4">
      <TimelineReasoningExpansionProvider>
        <ThreadTimelineRows
          threadId="thr_activity_story"
          threadRuntimeDisplayStatus="idle"
          workspaceRootPath={undefined}
          timelineRows={[
            turn,
            conversationRow({
              role: "assistant",
              text: "The reading column is ready.",
              createdAt: completedAt,
            }),
          ]}
        />
      </TimelineReasoningExpansionProvider>
    </div>
  );
}
