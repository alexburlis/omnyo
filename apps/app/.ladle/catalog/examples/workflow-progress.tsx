import {
  WorkflowPhaseStrip,
  WorkflowProgress,
  type WorkflowProgressAgent,
  type WorkflowProgressSnapshot,
} from "@omnyo/shared-ui/workflow-progress";

function agent(
  index: number,
  label: string,
  state: WorkflowProgressAgent["state"],
  phaseIndex: number,
  extra: Partial<WorkflowProgressAgent> = {},
): WorkflowProgressAgent {
  return {
    index,
    label,
    state,
    phaseIndex,
    model: "claude-opus-4",
    attempt: 1,
    cached: false,
    lastProgressAt: 0,
    ...extra,
  };
}

const PROGRESS: WorkflowProgressSnapshot = {
  phases: [
    { index: 1, title: "Research" },
    { index: 2, title: "Draft" },
    { index: 3, title: "Review" },
  ],
  agents: [
    agent(1, "scan-competitors", "done", 1, {
      tokens: 48_200,
      toolCalls: 31,
      durationMs: 94_000,
    }),
    agent(2, "read-changelog", "done", 1, {
      tokens: 12_900,
      durationMs: 41_000,
    }),
    agent(3, "draft-post", "running", 2, { tokens: 20_400, toolCalls: 9 }),
    agent(4, "draft-faq", "queued", 2),
  ],
};

export function WorkflowProgressExample() {
  return (
    <div className="flex w-full max-w-lg flex-col gap-3">
      <WorkflowPhaseStrip progress={PROGRESS} settled={false} showLabels />
      <WorkflowProgress progress={PROGRESS} settled={false} collapsiblePhases />
    </div>
  );
}
