import type { ReactNode } from "react";
import {
  QuestionFormActions,
  QuestionFormFrame,
  QuestionNoteField,
  QuestionOptionCards,
  QuestionOptionCompare,
  QuestionPromptText,
  QuestionStepper,
  type QuestionFormSize,
} from "@omnyo/shared-ui/question-form";
import type { Question } from "@omnyo/shared-ui/question-form-state";
import { ThreadQuestionFormHost } from "@/components/thread/user-questions/ThreadQuestionFormHost";
import { StoryCard, StoryRow } from "../../../.ladle/story-card";
import {
  QuestionForm,
  QuestionPendingStatus,
  QuestionPreview,
  useAppQuestionFormController,
} from "./question-form";

export default {
  title: "ui/Question Form",
};

const depthQuestion: Question = {
  id: "depth",
  prompt: "Which Team Chat depth tweaks should I apply to the plugin?",
  shortLabel: "Team Chat depth",
  multiSelect: false,
  allowFreeText: true,
  additiveNotes: true,
  context:
    "Notes so far cover the composer fix and the GitHub App reconnect. The tweaks ship in the same build behind no flag.",
  options: [
    {
      value: "core",
      label: "Avatars, composer lift and inset wells",
      description:
        "Smallest change with the most effect. Layout stays as it is.",
      recommended: true,
    },
    {
      value: "all",
      label: "All five tweaks",
      description:
        "Also moves the sidebar to a deeper tone and turns the thread pane into a sheet.",
    },
    {
      value: "avatars",
      label: "Tinted avatars only",
      description: "Adds colour and no shadows.",
    },
    {
      value: "none",
      label: "None yet",
      description: "Leave the plugin as it is. Say what to change in a note.",
    },
  ],
};

const tile = (label: string, tone: string) =>
  `<div style="display:grid;place-items:center;aspect-ratio:16/10;border-radius:8px;background:${tone};color:white;font:600 13px system-ui">${label}</div>`;

const layoutQuestion: Question = {
  id: "layout",
  prompt: "Which Launchpad layout should ship first?",
  shortLabel: "Layout",
  multiSelect: false,
  allowFreeText: true,
  options: [
    {
      value: "grid",
      label: "Grid of cards",
      description: "Every project as a card with its status and last chat.",
      preview: tile("Grid", "oklch(0.55 0.12 265)"),
      recommended: true,
    },
    {
      value: "list",
      label: "Compact list",
      description: "One row per project. Fits twice as many on screen.",
      preview: tile("List", "oklch(0.55 0.11 160)"),
    },
    {
      value: "code",
      label: "Text summary",
      description: "Plain text previews keep their spacing.",
      preview: "Project      Status\nomnyo        3 chats\nkasten       idle",
    },
    { value: "later", label: "Decide later" },
  ],
};

const multiSelectQuestion: Question = {
  id: "areas",
  prompt: "Which areas should I update?",
  shortLabel: "Areas",
  multiSelect: true,
  allowFreeText: true,
  options: [
    { value: "app", label: "App", description: "Desktop and web client." },
    { value: "cli", label: "CLI", description: "The omnyo command." },
    { value: "docs", label: "Docs" },
  ],
};

const freeTextQuestion: Question = {
  id: "name",
  prompt: "What should the new channel be called?",
  shortLabel: "Name",
  multiSelect: false,
  allowFreeText: true,
  options: [],
};

const noop = () => {};

function Stage({
  width = 640,
  children,
}: {
  width?: number;
  children: ReactNode;
}) {
  return (
    <ThreadQuestionFormHost submitHint="⌘↩">
      <div
        className="rounded-2xl border border-border-hairline bg-surface-raised-solid px-4 py-3 shadow-card"
        style={{ width }}
      >
        {children}
      </div>
    </ThreadQuestionFormHost>
  );
}

function Inline({
  questions,
  draftKey,
  submissionPending,
  width,
}: {
  questions: readonly Question[];
  draftKey: string;
  submissionPending?: boolean;
  width?: number;
}) {
  return (
    <Stage width={width}>
      <QuestionForm
        draftKey={`story:${draftKey}`}
        questions={questions}
        disabled={false}
        cancelDisabled={false}
        cancelLabel="Skip"
        submissionPending={submissionPending}
        onSubmit={noop}
        onCancel={noop}
      />
    </Stage>
  );
}

function Composed({
  questions,
  draftKey,
  size,
  compare = false,
  pending = false,
}: {
  questions: readonly Question[];
  draftKey: string;
  size: QuestionFormSize;
  compare?: boolean;
  pending?: boolean;
}) {
  const { controller } = useAppQuestionFormController({
    draftKey: `story:${draftKey}`,
    questions,
    disabled: pending,
    cancelDisabled: pending,
    onSubmit: noop,
    onCancel: noop,
  });

  if (!controller) return null;

  return (
    <QuestionFormFrame controller={controller} className="gap-4">
      <QuestionStepper controller={controller} variant="pills" />
      <QuestionPromptText
        question={controller.currentQuestion}
        size={size}
        showOptional
      />
      {compare ? (
        <QuestionOptionCompare
          controller={controller}
          renderPreview={(preview) => <QuestionPreview preview={preview} />}
        />
      ) : null}
      <div className="flex flex-col gap-3">
        <QuestionOptionCards controller={controller} size={size} />
        <QuestionNoteField controller={controller} size={size} />
      </div>
      <QuestionFormActions
        controller={controller}
        size={size}
        cancelLabel={questions.length > 1 ? "Skip all" : "Skip"}
        status={pending ? <QuestionPendingStatus action="submit" /> : undefined}
      />
    </QuestionFormFrame>
  );
}

export const Cards = () => (
  <StoryCard className="m-0 p-4" labelWidth="160px">
    <StoryRow label="Compact" hint="Inline card and drawer">
      <Inline questions={[depthQuestion]} draftKey="cards-compact" />
    </StoryRow>
    <StoryRow label="Comfortable" hint="Decision view answer pane">
      <Stage width={460}>
        <Composed
          questions={[depthQuestion]}
          draftKey="cards-comfortable"
          size="comfortable"
        />
      </Stage>
    </StoryRow>
    <StoryRow label="Multi-select" hint="Checkbox marks, additive note">
      <Inline questions={[multiSelectQuestion]} draftKey="cards-multi" />
    </StoryRow>
  </StoryCard>
);

export const Note = () => (
  <StoryCard className="m-0 p-4" labelWidth="160px">
    <StoryRow label="Note beside options" hint="Click it to grow">
      <Stage width={460}>
        <Composed
          questions={[depthQuestion]}
          draftKey="note-comfortable"
          size="comfortable"
        />
      </Stage>
    </StoryRow>
    <StoryRow label="Answer field" hint="No options: full height">
      <Inline questions={[freeTextQuestion]} draftKey="note-answer" />
    </StoryRow>
  </StoryCard>
);

export const CompareGrid = () => (
  <StoryCard className="m-0 p-4" labelWidth="160px">
    <StoryRow label="Two columns" hint="At 520 px and wider">
      <Stage width={720}>
        <Composed
          questions={[layoutQuestion]}
          draftKey="compare-wide"
          size="comfortable"
          compare
        />
      </Stage>
    </StoryRow>
    <StoryRow label="One column" hint="Below 520 px">
      <Stage width={420}>
        <Composed
          questions={[layoutQuestion]}
          draftKey="compare-narrow"
          size="comfortable"
          compare
        />
      </Stage>
    </StoryRow>
    <StoryRow label="Inline preview" hint="Selected option only">
      <Inline questions={[layoutQuestion]} draftKey="compare-inline" />
    </StoryRow>
  </StoryCard>
);

export const FooterStates = () => (
  <StoryCard className="m-0 p-4" labelWidth="160px">
    <StoryRow label="Steps" hint="Pills, Back, ↩ and Next">
      <Stage width={560}>
        <Composed
          questions={[depthQuestion, multiSelectQuestion, freeTextQuestion]}
          draftKey="footer-steps"
          size="comfortable"
        />
      </Stage>
    </StoryRow>
    <StoryRow label="Tabs" hint="Inline card">
      <Inline
        questions={[depthQuestion, multiSelectQuestion]}
        draftKey="footer-tabs"
      />
    </StoryRow>
    <StoryRow label="Sending" hint="Visible and disabled">
      <Inline
        questions={[depthQuestion]}
        draftKey="footer-sending"
        submissionPending
      />
    </StoryRow>
    <StoryRow label="Sending" hint="Comfortable">
      <Stage width={460}>
        <Composed
          questions={[depthQuestion]}
          draftKey="footer-sending-comfortable"
          size="comfortable"
          pending
        />
      </Stage>
    </StoryRow>
  </StoryCard>
);
