import type { ReactNode } from "react";
import { CONTEXT_CARD_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  WorkflowPhaseStrip,
  WorkflowProgress,
  WorkflowRunSummary,
  WorkflowStatusPill,
  type WorkflowProgressAgent,
  type WorkflowProgressSnapshot,
  type WorkflowStatusPillState,
} from "@omnyo/shared-ui/workflow-progress";
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { WorkflowProgressExample } from "../../../.ladle/catalog/examples/workflow-progress";
import workflowProgressSource from "../../../.ladle/catalog/examples/workflow-progress.tsx?raw";

export default { title: "components/Workflow progress" };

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

const PHASES = [
  { index: 1, title: "Research" },
  { index: 2, title: "Draft" },
  { index: 3, title: "Review" },
] as const;

const RUNNING: WorkflowProgressSnapshot = {
  phases: PHASES,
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

const FINISHED: WorkflowProgressSnapshot = {
  phases: PHASES,
  agents: [
    agent(1, "scan-competitors", "done", 1, {
      tokens: 48_200,
      toolCalls: 31,
      durationMs: 94_000,
    }),
    agent(2, "draft-post", "done", 2, { tokens: 61_000, durationMs: 188_000 }),
    agent(3, "review-post", "done", 3, { tokens: 9_800, durationMs: 52_000 }),
  ],
};

const FAILED: WorkflowProgressSnapshot = {
  phases: PHASES,
  agents: [
    agent(1, "scan-competitors", "done", 1, { durationMs: 94_000 }),
    agent(2, "draft-post", "failed", 2, {
      attempt: 2,
      durationMs: 120_000,
      error: "The model stopped after 40 tool calls without a draft.",
    }),
    agent(3, "review-post", "skipped", 3),
  ],
};

const EVERY_AGENT_STATE: WorkflowProgressSnapshot = {
  phases: [{ index: 1, title: "Agents" }],
  agents: [
    agent(1, "done-agent", "done", 1, { durationMs: 30_000 }),
    agent(2, "running-agent", "running", 1),
    agent(3, "queued-agent", "queued", 1),
    agent(4, "failed-agent", "failed", 1, { durationMs: 9_000 }),
    agent(5, "skipped-agent", "skipped", 1),
    agent(6, "cancelled-agent", "cancelled", 1),
    agent(7, "retried-agent", "running", 1, { attempt: 3 }),
    agent(8, "cached-agent", "done", 1, { cached: true }),
    agent(9, "tiered-agent:opus/high", "done", 1, { durationMs: 61_000 }),
  ],
};

const LONG: WorkflowProgressSnapshot = {
  phases: [
    {
      index: 1,
      title: "Compare the three published pricing pages against our own",
    },
  ],
  agents: [
    agent(
      1,
      "summarize-competitor-pricing-page-and-note-every-plan-limit",
      "failed",
      1,
      {
        tokens: 1_240_000,
        toolCalls: 412,
        durationMs: 905_000,
        error:
          "The page at https://example.com/pricing/enterprise/contact-sales redirected eleven times and the agent gave up before reading any plan.",
      },
    ),
  ],
};

const MANY_PHASES: WorkflowProgressSnapshot = {
  phases: Array.from({ length: 10 }, (_, i) => ({
    index: i + 1,
    title: `Batch ${i + 1}`,
  })),
  agents: Array.from({ length: 10 }, (_, i) =>
    agent(
      i + 1,
      `worker-${i + 1}`,
      i < 5 ? "done" : i === 5 ? "running" : "queued",
      i + 1,
    ),
  ),
};

const PILL_STATES: readonly WorkflowStatusPillState[] = [
  "queued",
  "completed",
  "failed",
  "cancelled",
];

function Column({ children }: { children: ReactNode }) {
  return <div className="w-full max-w-lg">{children}</div>;
}

function RunCard({ children }: { children: ReactNode }) {
  return (
    <div
      className={cn(
        CONTEXT_CARD_CLASS,
        "flex min-h-8 w-full max-w-lg items-center px-3.5 text-xs",
      )}
    >
      {children}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="workflow-progress">
      <Guide
        use={[
          "Showing the phases of a workflow run, and the agents in each, while it runs and after it ends.",
          "One line about a run, with its current phase and agent count.",
          "A word for the state of a whole run.",
        ]}
        avoid={[
          "How far along one task is: use Progress.",
          "A flow that someone moves through: use Steps.",
          "A thing with a state, details and actions: use Status row.",
        ]}
      />
      <Example
        source={workflowProgressSource}
        note="WorkflowProgress draws the phases and their agents. WorkflowPhaseStrip draws one bar per phase above it. Pass settled once the run has ended, so unfinished agents read as stopped."
      >
        <WorkflowProgressExample />
      </Example>
      <Section
        title="Variants"
        note="WorkflowProgress, WorkflowPhaseStrip and WorkflowRunSummary show the same snapshot at different sizes. WorkflowStatusPill takes only the state of the run."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="WorkflowProgress, static. Every phase is open">
            <Column>
              <WorkflowProgress progress={RUNNING} settled={false} />
            </Column>
          </Specimen>
          <Specimen label="WorkflowProgress, collapsiblePhases. Phases with only finished agents start folded while the run is going">
            <Column>
              <WorkflowProgress
                progress={RUNNING}
                settled={false}
                collapsiblePhases
              />
            </Column>
          </Specimen>
          <Specimen label="WorkflowPhaseStrip with showLabels">
            <Column>
              <WorkflowPhaseStrip
                progress={RUNNING}
                settled={false}
                showLabels
              />
            </Column>
          </Specimen>
          <Specimen label="WorkflowPhaseStrip with more than eight phases becomes one bar">
            <Column>
              <WorkflowPhaseStrip
                progress={MANY_PHASES}
                settled={false}
                showLabels
              />
            </Column>
          </Specimen>
          <Specimen label="WorkflowRunSummary, one line for a card">
            <RunCard>
              <WorkflowRunSummary
                name="Weekly launch post"
                progress={RUNNING}
                elapsed="2m 14s"
                icon={
                  <Icon
                    name="Workflow"
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                }
              />
            </RunCard>
          </Specimen>
          <Specimen label="WorkflowStatusPill">
            <div className="flex flex-wrap gap-2">
              {PILL_STATES.map((state) => (
                <WorkflowStatusPill key={state} state={state} />
              ))}
            </div>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="States of a run"
        note="Pass settled when the run has ended, and terminalState to say how. A settled run shows agents that never finished as stopped. When a run fails, pass currentPhaseIndex too. Without it the last phase that has agents is read as the one that failed."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Running">
            <Column>
              <WorkflowProgress progress={RUNNING} settled={false} />
            </Column>
          </Specimen>
          <Specimen label="Completed">
            <Column>
              <WorkflowProgress
                progress={FINISHED}
                settled
                terminalState="completed"
              />
            </Column>
          </Specimen>
          <Specimen label="Failed, with the error shown under the phases">
            <Column>
              <WorkflowProgress
                progress={FAILED}
                settled
                terminalState="failed"
                currentPhaseIndex={2}
                error="Stopped: the draft phase failed twice."
              />
            </Column>
          </Specimen>
          <Specimen label="Stopped before it finished">
            <Column>
              <WorkflowProgress
                progress={RUNNING}
                settled
                terminalState="cancelled"
              />
            </Column>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="States of an agent"
        note="Each line shows its state with an icon and a hidden label. Attempts above one, cached results and the tier in the label are shown on the line."
      >
        <Stage>
          <Column>
            <WorkflowProgress progress={EVERY_AGENT_STATE} settled={false} />
          </Column>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="Names are cut with an ellipsis, and the full name shows when the pointer rests on it. Error text wraps. Below 26 rem the agent type and model hide, and below 20 rem the token and tool call counts hide too."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Long names and error">
            <Column>
              <WorkflowProgress
                progress={LONG}
                settled
                terminalState="failed"
              />
            </Column>
          </Specimen>
          <Specimen label="A narrow panel, 18 rem">
            <div className="w-72 max-w-full">
              <WorkflowProgress
                progress={RUNNING}
                settled={false}
                collapsiblePhases
              />
            </div>
          </Specimen>
          <Specimen label="A narrow card, 16 rem">
            <div className="w-64 max-w-full">
              <RunCard>
                <WorkflowRunSummary
                  name="Weekly launch post"
                  progress={RUNNING}
                  elapsed="2m 14s"
                />
              </RunCard>
            </div>
          </Specimen>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "With collapsiblePhases, moves to each phase that has agents. Agents are skipped unless you pass onAgentActivate and the agent is actionable.",
            ],
            [
              "Return or Space",
              "Folds or opens the phase, or runs onAgentActivate on the agent.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
