import { useId, type ComponentProps } from "react";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { Label } from "@omnyo/shared-ui/label";
import {
  CatalogPage,
  Example,
  Facts,
  Force,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { CheckboxExample } from "../../../.ladle/catalog/examples/checkbox";
import checkboxSource from "../../../.ladle/catalog/examples/checkbox.tsx?raw";

export default { title: "components/Checkbox" };

type CheckboxProps = ComponentProps<typeof Checkbox>;

/**
 * The Label follows the Checkbox as its sibling, so a disabled box dims its
 * label too. A message goes in the second column, under the label.
 */
function CheckRow({
  label,
  description,
  error,
  isFocused = false,
  ...props
}: CheckboxProps & {
  label: string;
  description?: string;
  error?: string;
  isFocused?: boolean;
}) {
  const id = useId();
  const messageId = `${id}-message`;
  const message = error ?? description;

  const box = (
    <Checkbox
      id={id}
      aria-describedby={message === undefined ? undefined : messageId}
      {...props}
    />
  );

  return (
    <div className="grid min-w-0 grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1">
      {isFocused ? <Force state="focus">{box}</Force> : box}
      <Label htmlFor={id} className="leading-4">
        {label}
      </Label>
      {message === undefined ? null : (
        <p
          id={messageId}
          role={error === undefined ? undefined : "alert"}
          className={
            error === undefined
              ? "col-start-2 text-xs text-muted-foreground"
              : "col-start-2 text-xs text-destructive-text"
          }
        >
          {message}
        </p>
      )}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="checkbox">
      <Guide
        use={[
          "Any number of options, including none, that take effect when the person saves.",
          "A single yes that must be given before going on, such as agreeing to a warning.",
          "A parent that selects all of its children. It shows a dash when only some are chosen.",
        ]}
        avoid={[
          "A setting that applies the moment it is flipped: use Switch.",
          "Exactly one choice: use Radio group.",
          "Options that look like buttons and act at once: use Toggle group.",
        ]}
      />
      <Example
        source={checkboxSource}
        note="Place the Label after the Checkbox and join them with htmlFor. Clicking the label toggles the box."
      >
        <CheckboxExample />
      </Example>
      <Section
        title="States"
        note='A checkbox has no hover or pressed style. Indeterminate is a value, set with checked="indeterminate". Pressing it turns the box on.'
      >
        <Stage>
          <SpecimenGrid minWidth="11rem">
            <Specimen label="Unchecked">
              <CheckRow label="Run tests" />
            </Specimen>
            <Specimen label="Checked">
              <CheckRow label="Run tests" defaultChecked />
            </Specimen>
            <Specimen label="Indeterminate">
              <CheckRow label="Run tests" checked="indeterminate" />
            </Specimen>
            <Specimen label="Focus">
              <CheckRow label="Run tests" isFocused />
            </Specimen>
            <Specimen label="Focus, checked">
              <CheckRow label="Run tests" defaultChecked isFocused />
            </Specimen>
            <Specimen label="Disabled">
              <CheckRow label="Run tests" disabled />
            </Specimen>
            <Specimen label="Disabled, checked">
              <CheckRow label="Run tests" defaultChecked disabled />
            </Specimen>
            <Specimen label="Invalid">
              <CheckRow label="Run tests" aria-invalid="true" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Description and error"
        note="Join a description or an error to the box with aria-describedby. Set aria-invalid on the box to draw its red border, and show the error in place of the description."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Description">
              <CheckRow
                label="Delete the worktree"
                description="The branch stays on the remote."
              />
            </Specimen>
            <Specimen label="Error replaces it">
              <CheckRow
                label="Delete the worktree"
                description="The branch stays on the remote."
                error="Tick this box to continue."
                aria-invalid="true"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The box stays 16 px. Its hit area grows on touch screens, so a tap near it still counts."
      >
        <Stage>
          <CheckRow label="Run tests" defaultChecked />
        </Stage>
        <Facts
          columns={["Input", "Box", "Hit area"]}
          rows={[
            ["Mouse", "16 px", "24 px"],
            ["Touch", "16 px", "44 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long label wraps. The box stays at the top of the first line."
      >
        <Stage>
          <div className="w-full max-w-64">
            <CheckRow
              label="Keep this worktree on the machine after the chat is archived, so I can reopen it later"
              defaultChecked
            />
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the next checkbox."],
            ["Space", "Turns the focused box on or off."],
            ["Return", "Nothing."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
