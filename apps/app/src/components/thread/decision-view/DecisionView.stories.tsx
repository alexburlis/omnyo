import { useState, type ReactNode } from "react";
import type { Question } from "@omnyo/shared-ui/question-form-state";
import { ThreadQuestionFormHost } from "@/components/thread/user-questions/ThreadQuestionFormHost";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { StoryCard, StoryRow } from "../../../../.ladle/story-card";
import { selectDecisionBackgroundMessages } from "./decision-background";
import type { DecisionContextSource } from "./DecisionContextPane";
import { DecisionMinimizedBar } from "./DecisionMinimizedBar";
import { DecisionView } from "./DecisionView";
import type { DecisionRequest } from "./useThreadDecisionRequest";

export default {
  title: "thread/Decision View",
};

const THREAD_ID = "thr_story_decision";

const PROVIDER = "Claude Code";

const ASKED_AT = Date.now() - 4 * 60_000;

const layoutQuestion: Question = {
  id: "layout",
  prompt: "Which layout should the settings page use?",
  shortLabel: "Settings layout",
  multiSelect: false,
  allowFreeText: true,
  additiveNotes: true,
  options: [
    {
      value: "tabs",
      label: "Tabs across the top",
      description: "Keeps every section one click away; fits up to six areas.",
      recommended: true,
    },
    {
      value: "sidebar",
      label: "Sidebar navigation",
      description: "Scales to many sections and leaves room for search.",
    },
    {
      value: "single",
      label: "One long page",
      description: "No navigation at all; anchors jump between sections.",
    },
  ],
};

const previewQuestion: Question = {
  ...layoutQuestion,
  options: [
    {
      value: "tabs",
      label: "Tabs across the top",
      description: "Every section one click away.",
      recommended: true,
      preview:
        "```tsx\n<Tabs>\n  <Tab>General</Tab>\n  <Tab>Agents</Tab>\n  <Tab>Machines</Tab>\n</Tabs>\n```",
    },
    {
      value: "sidebar",
      label: "Sidebar navigation",
      description: "Scales to many sections.",
      preview:
        "```tsx\n<Sidebar>\n  <SidebarItem>General</SidebarItem>\n  <SidebarItem>Agents</SidebarItem>\n</Sidebar>\n```",
    },
  ],
};

const multiQuestions: Question[] = [
  {
    ...layoutQuestion,
    context:
      "The settings page now has **nine** sections. Tabs stop fitting at about six on a 13-inch screen, so the choice decides whether search is needed.",
  },
  {
    id: "search",
    prompt: "Should settings get a search field?",
    shortLabel: "Search",
    multiSelect: false,
    allowFreeText: true,
    additiveNotes: true,
    options: [
      { value: "yes", label: "Yes, above the navigation" },
      { value: "no", label: "No, not yet" },
    ],
  },
  {
    id: "extras",
    prompt: "Anything I should keep exactly as it is?",
    shortLabel: "Keep as is",
    multiSelect: false,
    allowFreeText: true,
    optional: true,
    options: [],
  },
];

const providerQuestion: Question = {
  id: "q0",
  prompt: "The migration touches 41 files. Should I split it into two PRs?",
  shortLabel: "Question 1",
  multiSelect: false,
  allowFreeText: true,
  options: [
    { value: "split", label: "Split into two PRs" },
    { value: "one", label: "Keep one PR" },
  ],
};

function request(
  questions: Question[],
  overrides: Partial<DecisionRequest> = {},
): DecisionRequest {
  return {
    key: `story:${questions.map((question) => question.id).join(",")}`,
    source: "native",
    optional: false,
    questions,
    askedAt: ASKED_AT,
    draftKey: `story-decision:${questions[0]?.id ?? "empty"}`,
    cancelLabel: questions.length > 1 ? "Skip all" : "Skip",
    interactionId: null,
    busy: false,
    cancelDisabled: false,
    error: null,
    submit: () => new Promise((resolve) => setTimeout(resolve, 900)),
    cancel: async () => {},
    ...overrides,
  };
}

const backgroundRows = [
  conversationRow({
    id: "msg_earlier",
    createdAt: ASKED_AT - 9 * 60_000,
    role: "assistant",
    text: "I mapped every settings section. There are nine today: General, Agents, Machines, Projects, Plugins, Skills, Team, Updates and Archive.",
  }),
  conversationRow({
    id: "msg_latest",
    createdAt: ASKED_AT - 30_000,
    role: "assistant",
    text: "Two layouts fit what we have:\n\n- **Tabs** keep each section one click away, but nine tabs overflow on a 13-inch screen.\n- **A sidebar** scales further and leaves room for search, at the cost of horizontal space.\n\nI can build either in about the same time.",
  }),
];

const backgroundContext: DecisionContextSource = {
  background: selectDecisionBackgroundMessages(backgroundRows, {
    askedAt: ASKED_AT,
  }),
  timeline: null,
  onOpenInChat: () => {},
};

function Stage({
  width,
  height,
  decision,
  context,
  initiallyMinimized = false,
}: {
  width: number;
  height: number;
  decision: DecisionRequest;
  context?: DecisionContextSource;
  initiallyMinimized?: boolean;
}) {
  const [minimized, setMinimized] = useState(initiallyMinimized);

  return (
    <div
      className="relative overflow-hidden rounded-xl border border-border-hairline bg-background"
      style={{ width, height }}
    >
      {minimized ? (
        <div className="absolute inset-x-0 bottom-0 px-4 pb-2">
          <DecisionMinimizedBar
            threadId={THREAD_ID}
            prompt={decision.questions[0]?.prompt ?? ""}
            providerName={PROVIDER}
            askedAt={decision.askedAt}
            onAnswer={() => setMinimized(false)}
          />
        </div>
      ) : (
        <ThreadQuestionFormHost active submitHint="⌘↩">
          <DecisionView
            request={decision}
            threadId={THREAD_ID}
            providerName={PROVIDER}
            context={context}
            onMinimize={() => setMinimized(true)}
          />
        </ThreadQuestionFormHost>
      )}
    </div>
  );
}

function Frame({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <StoryCard className="m-0 p-4">
      <StoryRow className="grid-cols-1 gap-y-3 px-0" label={label} hint={hint}>
        {children}
      </StoryRow>
    </StoryCard>
  );
}

export function WideBackground() {
  return (
    <Frame
      label="wide pane, transcript background"
      hint="no agent context or previews, so the left column shows what the agent said before asking"
    >
      <Stage
        width={1100}
        height={720}
        decision={request([layoutQuestion])}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function WideCompare() {
  return (
    <Frame
      label="wide pane, option previews"
      hint="previews and a background: the switch starts on Compare options"
    >
      <Stage
        width={1100}
        height={720}
        decision={request([previewQuestion])}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function MultiQuestion() {
  return (
    <Frame
      label="three questions"
      hint="the header carries the stepper; the first question's own context wins over the transcript"
    >
      <Stage
        width={1100}
        height={720}
        decision={request(multiQuestions)}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function NoContext() {
  return (
    <Frame
      label="no context"
      hint="nothing to show beside the answer, so one centred column"
    >
      <Stage width={1100} height={720} decision={request([layoutQuestion])} />
    </Frame>
  );
}

export function Narrow560() {
  return (
    <Frame
      label="narrow pane (560px)"
      hint="context stacks above the answer and clips with Show all"
    >
      <Stage
        width={560}
        height={860}
        decision={request(multiQuestions.slice(1))}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function MinimizedBar() {
  return (
    <Frame
      label="minimized"
      hint="Esc or Minimize leaves one line above the composer; Answer brings it back"
    >
      <Stage
        width={1100}
        height={240}
        decision={request([layoutQuestion])}
        context={backgroundContext}
        initiallyMinimized
      />
    </Frame>
  );
}

export function ProviderQuestion() {
  return (
    <Frame
      label="provider question"
      hint="asked through the agent's own tool; Cancel stops the turn"
    >
      <Stage
        width={1100}
        height={720}
        decision={request([providerQuestion], {
          key: "pi:story",
          source: "provider",
          cancelLabel: "Cancel",
          interactionId: "pi_story",
        })}
        context={backgroundContext}
      />
    </Frame>
  );
}

ErrorState.storyName = "Error";

export function ErrorState() {
  return (
    <Frame
      label="answer not sent"
      hint="the dot turns to the error tone and the alert sits under the answer"
    >
      <Stage
        width={1100}
        height={720}
        decision={request([layoutQuestion], {
          error: "The connection to this machine dropped. Submit it again.",
        })}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function Sending() {
  return (
    <Frame
      label="sending"
      hint="the form stays visible but locked while the answer is delivered"
    >
      <Stage
        width={1100}
        height={720}
        decision={request([layoutQuestion], {
          busy: true,
          cancelDisabled: true,
        })}
        context={backgroundContext}
      />
    </Frame>
  );
}
