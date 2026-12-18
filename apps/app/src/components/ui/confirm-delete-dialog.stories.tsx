import { useState } from "react";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Guide,
  Section,
} from "../../../.ladle/catalog/catalog-page";
import { ConfirmDeleteDialogExample } from "../../../.ladle/catalog/examples/confirm-delete-dialog";
import confirmSource from "../../../.ladle/catalog/examples/confirm-delete-dialog.tsx?raw";

export default { title: "components/Confirm delete dialog" };

export function Overview() {
  return (
    <CatalogPage id="confirm-delete-dialog">
      <Guide
        use={[
          "Removing or ending something that cannot be brought back, such as a project or a terminal session.",
          "A question with one safe answer, Cancel, and one that costs something.",
        ]}
        avoid={[
          "A change that can be undone: just make it.",
          "Anything with fields: use Dialog.",
          "Renaming: use Rename dialog.",
        ]}
      />
      <Example
        source={confirmSource}
        note="Say in the description what will be lost, and name the action on the button, such as Remove project, never OK. You open and close it from your own state, so there is no trigger."
      >
        <ConfirmDeleteDialogExample />
      </Example>
      <Section
        title="Open"
        note="The confirm button is red. Nothing but the dialog itself has focus, so a stray Return cannot confirm. A click outside does not close it. Esc and Cancel do. On a phone it is a sheet, as in Dialog."
      >
        <Frames story="components--confirm-delete-dialog--open" height={340} />
      </Section>
      <Section
        title="Deliberate"
        note='Pass intent="deliberate" when the person has already chosen the action and you only want a second look. The button is the default filled one, it takes focus, and Return confirms. Without intent, the dialog is the red kind above.'
      >
        <Frames
          story="components--confirm-delete-dialog--deliberate"
          height={340}
        />
      </Section>
      <Section
        title="Pending"
        note="While pending is true, both buttons are disabled and the confirm button shows a spinner. Esc still closes the dialog. Use confirmDisabled to hold the confirm button back until something else is done."
      >
        <Frames
          story="components--confirm-delete-dialog--pending"
          height={340}
        />
      </Section>
      <Section title="Props of the content">
        <Facts
          columns={["Prop", "What it does"]}
          rows={[
            ["title, description", "The question, and what will be lost."],
            ["confirmLabel", "The name of the action, on the confirm button."],
            [
              "pending",
              "Required. True while the action runs: both buttons are disabled and the confirm button spins.",
            ],
            [
              "confirmDisabled",
              "Disables only the confirm button, until something else is done.",
            ],
            [
              "intent",
              "consequence (the default) for a red button, deliberate for a filled one that takes focus.",
            ],
            [
              "onConfirm",
              "Runs on the confirm button. It does not close the dialog: set open to false yourself when the work is done.",
            ],
            [
              "onCancel",
              "Optional. Runs on the Cancel button only, not on Esc.",
            ],
            ["size", "A Button size for both buttons."],
          ]}
        />
      </Section>
      <Section
        title="In the iOS app"
        note="The iOS app can show the question as a system alert instead of this dialog."
      >
        <Facts
          columns={["Case", "What opens"]}
          rows={[
            ["A plain-text description", "The system alert."],
            ["A description that is not a string", "This dialog."],
            ["pending or confirmDisabled is true", "This dialog."],
            [
              "nativePresentation={false} on ConfirmDeleteDialog",
              "This dialog, always.",
            ],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab or Shift+Tab",
              "Moves between Cancel and the confirm button.",
            ],
            ["Return or Space", "Presses the button that has focus."],
            ["Esc", "Closes the dialog without confirming."],
            ["⌘ and . (full stop)", "Closes the dialog without confirming."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Open() {
  return (
    <FrameBody>
      <ConfirmDeleteDialogExample defaultOpen />
    </FrameBody>
  );
}

function Confirmation({
  intent,
  pending = false,
}: {
  intent?: "deliberate" | "consequence";
  pending?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(true);

  return (
    <ConfirmDeleteDialog open={isOpen} onOpenChange={setIsOpen}>
      <ConfirmDeleteDialogContent
        title="End terminal session?"
        description="npm run dev is still running. Ending the session stops it."
        confirmLabel="End session"
        intent={intent}
        pending={pending}
        onConfirm={() => setIsOpen(false)}
      />
    </ConfirmDeleteDialog>
  );
}

export function Deliberate() {
  return (
    <FrameBody>
      <Confirmation intent="deliberate" />
    </FrameBody>
  );
}

export function Pending() {
  return (
    <FrameBody>
      <Confirmation pending />
    </FrameBody>
  );
}
