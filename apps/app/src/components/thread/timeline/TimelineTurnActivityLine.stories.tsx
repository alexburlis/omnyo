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

function wakeup(
  id: string,
  startedAt: number,
  durationMs: number,
  failures = 0,
  status: "completed" | "error" = "completed",
) {
  return {
    ...turnRow({
      id,
      turnId: `turn-${id}`,
      threadId: "thr_activity_story",
      createdAt: startedAt,
      startedAt,
      sourceSeqStart: startedAt,
      sourceSeqEnd: startedAt + 5,
      durationMs,
      status,
    }),
    activity: {
      commands: 1,
      failures,
      files: 0,
      searches: 0,
      tools: 0,
      warnings: 0,
    },
  };
}

function storyNote(id: string, createdAt: number, text: string) {
  return conversationRow({ id, role: "assistant", text, createdAt });
}

function StoryTimeline({
  rows,
}: {
  rows: Parameters<typeof ThreadTimelineRows>[0]["timelineRows"];
}) {
  return (
    <div className="w-full max-w-[836px] p-4">
      <TimelineReasoningExpansionProvider>
        <ThreadTimelineRows
          threadId="thr_activity_story"
          threadRuntimeDisplayStatus="idle"
          workspaceRootPath={undefined}
          timelineRows={rows}
        />
      </TimelineReasoningExpansionProvider>
    </div>
  );
}

const start = completedAt - 5_000_000;

export function UnattendedWakeupsRecovered() {
  return (
    <StoryTimeline
      rows={[
        wakeup("a", start, 5_000),
        storyNote("note-a", start + 6_000, "Timer set; waiting for the build."),
        wakeup("b", start + 60_000, 26_000),
        wakeup("c", start + 120_000, 4_320_000, 1),
        storyNote(
          "note-c",
          start + 4_500_000,
          "Build failed on the config query; retrying with a longer limit.",
        ),
        wakeup("d", start + 4_600_000, 70_000),
        conversationRow({
          role: "assistant",
          text: "The release failed because the package config query timed out, not the build itself. I raised the limit and the rerun passed.",
          createdAt: completedAt,
        }),
      ]}
    />
  );
}

export function UnattendedWakeupsAllQuick() {
  return (
    <StoryTimeline
      rows={[
        wakeup("a", start, 6_000),
        storyNote("note-a", start + 7_000, "Checked the publish job."),
        wakeup("b", start + 60_000, 9_000),
        wakeup("c", start + 120_000, 5_000),
        conversationRow({
          role: "assistant",
          text: "Published. The update feed lists the new build.",
          createdAt: completedAt,
        }),
      ]}
    />
  );
}

export function UnattendedWakeupsFailed() {
  return (
    <StoryTimeline
      rows={[
        wakeup("a", start, 25_000),
        wakeup("b", start + 60_000, 4_320_000, 0, "error"),
        conversationRow({
          role: "assistant",
          text: "The build fails at signing: the signing key is not in the vault.",
          createdAt: completedAt,
        }),
      ]}
    />
  );
}
