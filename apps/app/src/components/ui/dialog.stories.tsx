import { useId, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Guide,
  Section,
} from "../../../.ladle/catalog/catalog-page";
import { DialogExample } from "../../../.ladle/catalog/examples/dialog";
import dialogSource from "../../../.ladle/catalog/examples/dialog.tsx?raw";

export default { title: "components/Dialog" };

export function Overview() {
  return (
    <CatalogPage id="dialog">
      <Guide
        use={[
          "A short form that must be finished or cancelled before anything else.",
          "A decision that needs more than yes or no.",
          "On a phone it opens as a sheet from the bottom, with no extra code.",
        ]}
        avoid={[
          "Confirming a delete: use Confirmation.",
          "Renaming something with no name on screen to edit: use Rename dialog.",
          "A few controls next to a button: use Popover.",
          "A problem or a result: use Notice.",
        ]}
      />
      <Example
        source={dialogSource}
        note="DialogTrigger opens it and gets focus back when it closes. Give every dialog a DialogTitle."
      >
        <DialogExample />
      </Example>
      <Section
        title="Open"
        note="It opens in the middle of the window over a dim backdrop and is 32 rem wide at most. Pass sm:max-w-md for a small form, as here. A click on the backdrop closes it. Choose Phone above to see the sheet: drag its handle down or tap the backdrop to close it."
      >
        <Frames story="components--dialog--open" height={340} />
      </Section>
      <Section
        title="Busy"
        note="While the request runs, disable every control that could change or repeat it, and change the button label to the present tense. Esc, the close button and a click outside still close the dialog. If closing would lose work, pass hideCloseButton and prevent onEscapeKeyDown and onPointerDownOutside."
      >
        <Frames story="components--dialog--busy" height={340} />
      </Section>
      <Section
        title="Error"
        note="Say what went wrong inside the dialog, next to the field it is about. Keep the dialog open and keep what was typed. Set aria-invalid on the field and point to the message with aria-describedby."
      >
        <Frames story="components--dialog--failed" height={400} />
      </Section>
      <Section
        title="Long content"
        note="A dialog taller than the window scrolls as a whole, so its buttons can always be reached. For a long list, give the list its own max-h and overflow-y-auto instead, as here, so the title and the buttons stay in view. The dialog also cuts off anything drawn outside its box. Menus and popovers open in their own layer, so they are safe."
      >
        <Frames story="components--dialog--long" height={480} />
      </Section>
      <Section title="Focus">
        <Facts
          columns={["When", "Where focus goes"]}
          rows={[
            [
              "It opens on a desktop window",
              "The first control inside, here the name field. A dialog with no control takes focus itself.",
            ],
            [
              "It opens as a phone sheet",
              "The sheet itself. No field is focused, so the keyboard stays down.",
            ],
            [
              "Tab and Shift+Tab",
              "Move through the controls inside. Focus wraps and never reaches the page behind.",
            ],
            [
              "It closes",
              "Back to the control that had focus before it opened, when that control is still on the page.",
            ],
          ]}
        />
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            ["Close button", "28 px", "44 px"],
            ["Footer buttons, default size", "28 px", "36 px"],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab or Shift+Tab", "Moves between the controls in the dialog."],
            [
              "Return",
              "In a field, submits the form. On a button, presses it.",
            ],
            ["Esc", "Closes the dialog."],
            ["⌘ and . (full stop)", "Closes the dialog."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Open() {
  return (
    <FrameBody>
      <DialogExample defaultOpen />
    </FrameBody>
  );
}

function BranchDialog({
  isSaving = false,
  error = null,
}: {
  isSaving?: boolean;
  error?: string | null;
}) {
  const [isOpen, setIsOpen] = useState(true);
  const errorId = useId();

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New branch</DialogTitle>
          <DialogDescription>Branch from main in omnyo.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => e.preventDefault()}>
          <Input
            aria-label="Branch name"
            aria-invalid={error !== null}
            aria-describedby={error === null ? undefined : errorId}
            defaultValue="feat/design-system-library"
            disabled={isSaving}
          />
          {error === null ? null : (
            <Notice id={errorId} role="alert" tone="error">
              {error}
            </Notice>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={isSaving}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={isSaving} aria-busy={isSaving}>
              {isSaving ? "Creating" : "Create branch"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Busy() {
  return (
    <FrameBody>
      <BranchDialog isSaving />
    </FrameBody>
  );
}

export function Failed() {
  return (
    <FrameBody>
      <BranchDialog error="The branch feat/design-system-library already exists. Choose another name." />
    </FrameBody>
  );
}

const CHANGED_FILES = [
  "apps/app/.ladle/catalog/catalog-page.tsx",
  "apps/app/.ladle/catalog/examples/button.tsx",
  "apps/app/.ladle/catalog/examples/dialog.tsx",
  "apps/app/.ladle/catalog/examples/popover.tsx",
  "apps/app/.ladle/catalog/manifest.ts",
  "apps/app/src/components/ui/button.stories.tsx",
  "apps/app/src/components/ui/dialog.stories.tsx",
  "apps/app/src/components/ui/popover.stories.tsx",
  "apps/app/src/components/ui/tooltip.stories.tsx",
  "packages/shared-ui/src/components/ui/dialog.tsx",
  "packages/shared-ui/src/components/ui/popover.tsx",
  "packages/shared-ui/src/components/ui/tooltip.tsx",
];

export function Long() {
  const [isOpen, setIsOpen] = useState(true);

  return (
    <FrameBody>
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Commit changes</DialogTitle>
            <DialogDescription>
              {CHANGED_FILES.length} files changed on
              feat/design-system-library.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border font-mono text-xs">
            {CHANGED_FILES.map((file) => (
              <li key={file} className="truncate px-3 py-2">
                {file}
              </li>
            ))}
          </ul>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="button">Commit</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FrameBody>
  );
}
