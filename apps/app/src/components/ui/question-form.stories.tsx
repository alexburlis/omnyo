import { useEffect, useRef, type ReactNode } from "react";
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
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { QuestionFormExample } from "../../../.ladle/catalog/examples/question-form";
import questionFormSource from "../../../.ladle/catalog/examples/question-form.tsx?raw";
import {
  QuestionForm,
  QuestionPendingStatus,
  QuestionPreview,
  useAppQuestionFormController,
} from "./question-form";

export default {
  title: "components/Question form",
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
      preview: "omnyo       kasten\n3 chats     idle",
      recommended: true,
    },
    {
      value: "list",
      label: "Compact list",
      description: "One row per project. Fits twice as many on screen.",
      preview: "omnyo    3 chats\nkasten   idle",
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

const optionalQuestion: Question = {
  id: "reviewer",
  prompt: "Who should review the pull request?",
  shortLabel: "Reviewer",
  multiSelect: false,
  allowFreeText: true,
  optional: true,
  options: [
    { value: "bot", label: "The review bot" },
    { value: "me", label: "Me" },
  ],
};

const longQuestion: Question = {
  id: "long",
  prompt:
    "The staging deploy of feat/design-system-library failed its health check twice. Which recovery should I try first?",
  shortLabel: "Recovery",
  multiSelect: false,
  allowFreeText: true,
  context:
    "The first failure was a missing environment variable on the staging server. The second was a timeout while the database migration ran. Both happened after the same build finished, so the build itself is probably fine. Rolling back restores the previous release without running the migration.",
  options: [
    {
      value: "rollback",
      label:
        "Roll staging back to the previous release and investigate the migration on a copy of the database",
      description:
        "Safest, and slowest. The new release stays off staging until the migration is fixed.",
    },
    { value: "retry", label: "Retry the deploy once" },
  ],
};

const noop = () => {};

/** A form in the card a chat draws it in, with the thread's keyboard host. */
function FormCard({
  width = "max-w-md",
  children,
}: {
  width?: string;
  children: ReactNode;
}) {
  return (
    <ThreadQuestionFormHost submitHint="⌘↩">
      <div
        className={`w-full rounded-2xl border border-border-hairline bg-surface-raised-solid px-4 py-3 shadow-card ${width}`}
      >
        {children}
      </div>
    </ThreadQuestionFormHost>
  );
}

function Compact({
  questions,
  draftKey,
  submissionPending,
}: {
  questions: readonly Question[];
  draftKey: string;
  submissionPending?: boolean;
}) {
  return (
    <FormCard>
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
    </FormCard>
  );
}

/** The form built from its parts, as the Decision view does. */
function Comfortable({
  questions,
  draftKey,
  width,
  compare = false,
  pending = false,
  choose,
}: {
  questions: readonly Question[];
  draftKey: string;
  width?: string;
  compare?: boolean;
  pending?: boolean;
  /** An option to pick once, through the controller, to show a chosen state. */
  choose?: string;
}) {
  const size: QuestionFormSize = "comfortable";

  const { controller } = useAppQuestionFormController({
    draftKey: `story:${draftKey}`,
    questions,
    disabled: pending,
    cancelDisabled: pending,
    onSubmit: noop,
    onCancel: noop,
  });

  const hasChosen = useRef(false);

  useEffect(() => {
    if (controller === null || choose === undefined || hasChosen.current) {
      return;
    }

    hasChosen.current = true;
    controller.toggleOption(choose, false);
  }, [controller, choose]);

  if (!controller) return null;

  return (
    <FormCard width={width}>
      <QuestionFormFrame controller={controller} className="gap-4">
        <QuestionStepper controller={controller} variant="pills" />
        <QuestionPromptText
          question={controller.currentQuestion}
          size={size}
          showOptional
        />
        <div className="flex flex-col gap-3">
          {compare ? (
            <QuestionOptionCompare
              controller={controller}
              renderPreview={(preview) => <QuestionPreview preview={preview} />}
            />
          ) : (
            <QuestionOptionCards controller={controller} size={size} />
          )}
          <QuestionNoteField controller={controller} size={size} />
        </div>
        <QuestionFormActions
          controller={controller}
          size={size}
          cancelLabel={questions.length > 1 ? "Skip all" : "Skip"}
          status={
            pending ? <QuestionPendingStatus action="submit" /> : undefined
          }
        />
      </QuestionFormFrame>
    </FormCard>
  );
}

export function Overview() {
  return (
    <CatalogPage id="question-form">
      <Guide
        use={[
          "An agent needs an answer to go on: pick one option, pick several, or type a reply.",
          "One question, or a short series that the person can step through and change.",
          "Choices that need a sentence of explanation, or a preview to compare.",
        ]}
        avoid={[
          "A form with unrelated fields: use Text field, Select and Checkbox.",
          "Confirming something that cannot be undone: use Confirmation.",
          "Telling the person something with no answer needed: use Notice.",
        ]}
      />
      <Example
        source={questionFormSource}
        note="Choose an option and press Submit answer. The form hands your onSubmit an object with the chosen values for each question id. Without a thread around it, number keys and the Return hint are not shown."
      >
        <QuestionFormExample />
      </Example>
      <Section
        title="Variants"
        note="Compact is the card in a chat and the drawer. Comfortable is the answer pane of the Decision view, where there is more room. Build it from the exported parts, in the order shown here."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Compact, one question. Choosing an option only selects it">
            <Compact questions={[depthQuestion]} draftKey="cards-compact" />
          </Specimen>
          <Specimen label="Comfortable, one question, with the note under the options">
            <Comfortable
              questions={[depthQuestion]}
              draftKey="cards-comfortable"
              width="max-w-lg"
            />
          </Specimen>
          <Specimen label="Several choices: checkboxes and a note that adds to them">
            <Compact questions={[multiSelectQuestion]} draftKey="cards-multi" />
          </Specimen>
          <Specimen label="A series, compact: tabs with a count">
            <Compact
              questions={[depthQuestion, multiSelectQuestion]}
              draftKey="footer-tabs"
            />
          </Specimen>
          <Specimen label="A series, comfortable: pills with Back and Next">
            <Comfortable
              questions={[depthQuestion, multiSelectQuestion, freeTextQuestion]}
              draftKey="footer-steps"
              width="max-w-lg"
            />
          </Specimen>
          <Specimen label="No options: the note becomes the answer field">
            <Compact questions={[freeTextQuestion]} draftKey="note-answer" />
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Previews"
        note="An option can carry a preview, such as a text sketch or a snippet. Compact shows the preview of the chosen option under its card. QuestionOptionCompare lays all previews out side by side, in two columns when it is 520 px wide or more, and its cards can be chosen too. In the full-screen Decision view, the previews are the answer choices. Choose Light or Dark above to give the stage that width."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Compact">
            <Compact questions={[layoutQuestion]} draftKey="compare-inline" />
          </Specimen>
          <Specimen label="Comfortable, compared">
            <Comfortable
              questions={[layoutQuestion]}
              draftKey="compare-wide"
              width="max-w-3xl"
              compare
            />
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="States"
        note="Submit stays off until there is an answer, and every required question needs one. While an answer is sent, the options and buttons are off and a status replaces the Return hint."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Nothing chosen">
            <Comfortable
              questions={[layoutQuestion]}
              draftKey="state-empty"
              width="max-w-lg"
            />
          </Specimen>
          <Specimen label="An option chosen">
            <Comfortable
              questions={[depthQuestion]}
              draftKey="state-chosen"
              width="max-w-lg"
              choose="core"
            />
          </Specimen>
          <Specimen label="Optional question">
            <Compact questions={[optionalQuestion]} draftKey="state-optional" />
          </Specimen>
          <Specimen label="Sending, compact">
            <Compact
              questions={[depthQuestion]}
              draftKey="footer-sending"
              submissionPending
            />
          </Specimen>
          <Specimen label="Sending, comfortable">
            <Comfortable
              questions={[depthQuestion]}
              draftKey="footer-sending-comfortable"
              width="max-w-lg"
              pending
            />
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch sizes. Number-key hints are hidden on touch screens."
      >
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[["Cancel, Back, Next and Submit buttons", "28 px", "36 px"]]}
        />
      </Section>
      <Section
        title="Long content"
        note="Long labels wrap. Long context is cut to two lines, with a More button to read the rest."
      >
        <Stage>
          <Compact questions={[longQuestion]} draftKey="long-content" />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves into the options. With one choice allowed, only the chosen option, or the first, is a stop. Then the note, then the buttons.",
            ],
            [
              "Arrow keys",
              "With one choice allowed, move to the next or previous option and choose it.",
            ],
            ["Return or Space", "Chooses the option that has focus."],
            [
              "Return",
              "On the form itself, or on the chosen option of the last question: Next, or Submit on the last question.",
            ],
            [
              "Cmd or Ctrl + Return",
              "In the note: Next, or Submit on the last question.",
            ],
            [
              "1 to 9",
              "In a thread, chooses that option. The number after the last option goes to the note. Does nothing while a text field has focus.",
            ],
          ]}
        />
        <p className="max-w-2xl text-sm text-muted-foreground">
          In a series, choosing an option on a single-choice question moves on
          to the next unanswered one after a short pause.
        </p>
      </Section>
    </CatalogPage>
  );
}
