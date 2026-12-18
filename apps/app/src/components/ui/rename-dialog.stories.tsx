import { useEffect, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import {
  RenameDialog,
  useNameValidation,
} from "@omnyo/shared-ui/rename-dialog";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Guide,
  Section,
} from "../../../.ladle/catalog/catalog-page";
import { RenameDialogExample } from "../../../.ladle/catalog/examples/rename-dialog";
import renameSource from "../../../.ladle/catalog/examples/rename-dialog.tsx?raw";

export default { title: "components/Rename dialog" };

export function Overview() {
  return (
    <CatalogPage id="rename-dialog">
      <Guide
        use={[
          "Renaming a thread, project or machine from a menu or a settings row, where its name is not a field.",
          "A rename that needs a message about an empty or too long name.",
        ]}
        avoid={[
          "Renaming where the name is already shown: use Inline rename.",
          "A form with more than a name: use Dialog.",
          "Asking before a delete: use Confirmation.",
        ]}
      />
      <Example
        source={renameSource}
        note="RenameDialog is only the shell. It opens a Dialog, puts the cursor in your field with its text selected, and gives focus back to where it was when the dialog closes. You write the form inside it. The example only closes the dialog. In your code, save the name that validate returns, then close."
      >
        <RenameDialogExample />
      </Example>
      <Section
        title="Open"
        note="The shell passes your form a ref for the field. Attach it to the Input, so the shell can focus it."
      >
        <Frames story="components--rename-dialog--open" height={340} />
      </Section>
      <Section
        title="Error"
        note="useNameValidation trims the name and returns it. When the name is empty it returns null and sets validationMessage instead. Pass maxLength with a limit and a message to check the length too. Call clearMessage when the text changes, so the message goes away while the person fixes it."
      >
        <Frames story="components--rename-dialog--failed" height={380} />
      </Section>
      <Section title="Focus">
        <Facts
          columns={["When", "Where focus goes"]}
          rows={[
            [
              "It opens with a mouse",
              "The name field, with its text selected, ready to type over.",
            ],
            [
              "It opens on a touch screen",
              "Nowhere in the field. The keyboard stays down until the person taps it.",
            ],
            [
              "It closes",
              "Back to the control that had focus before it opened.",
            ],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Return", "In the field, submits the form."],
            ["Tab or Shift+Tab", "Moves between the field and the buttons."],
            ["Esc", "Closes the dialog without renaming."],
            ["⌘ and . (full stop)", "Closes the dialog without renaming."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Open() {
  return (
    <FrameBody>
      <RenameDialogExample defaultOpen />
    </FrameBody>
  );
}

function EmptyNameDialog() {
  const [isOpen, setIsOpen] = useState(true);

  const { validationMessage, validate, clearMessage } = useNameValidation({
    emptyMessage: "Thread name cannot be empty.",
  });

  useEffect(() => {
    validate("");
  }, [validate]);

  return (
    <RenameDialog open={isOpen} onOpenChange={setIsOpen}>
      {(inputRef) => (
        <form className="grid gap-4" onSubmit={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Rename thread</DialogTitle>
            <DialogDescription>Choose a new name.</DialogDescription>
          </DialogHeader>
          <Input
            ref={inputRef}
            aria-label="Thread name"
            aria-invalid={validationMessage !== null}
            defaultValue=""
            onChange={clearMessage}
          />
          {validationMessage === null ? null : (
            <p role="alert" className="text-sm text-destructive-text">
              {validationMessage}
            </p>
          )}
          <DialogFooter>
            <Button type="submit">Rename thread</Button>
          </DialogFooter>
        </form>
      )}
    </RenameDialog>
  );
}

export function Failed() {
  return (
    <FrameBody>
      <EmptyNameDialog />
    </FrameBody>
  );
}
