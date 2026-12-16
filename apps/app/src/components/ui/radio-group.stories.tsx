import { useId } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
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
import { RadioGroupExample } from "../../../.ladle/catalog/examples/radio-group";
import radioGroupSource from "../../../.ladle/catalog/examples/radio-group.tsx?raw";

export default { title: "components/Radio group" };

interface Choice {
  value: string;
  label: string;
}

const CHOICES: readonly Choice[] = [
  { value: "squash", label: "Squash" },
  { value: "rebase", label: "Rebase" },
];

const LONG_CHOICES: readonly Choice[] = [
  {
    value: "keep",
    label: "Keep the worktree on this machine after the chat is archived",
  },
  { value: "remove", label: "Remove the worktree" },
];

/** A group of options. The Label follows each item as its sibling. */
function Choices({
  label,
  choices = CHOICES,
  defaultValue,
  disabled,
  disabledValue,
  invalid,
  focusedValue,
  message,
}: {
  label: string;
  choices?: readonly Choice[];
  defaultValue?: string;
  disabled?: boolean;
  disabledValue?: string;
  invalid?: boolean;
  focusedValue?: string;
  message?: string;
}) {
  const id = useId();
  const messageId = `${id}-message`;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <RadioGroup
        aria-label={label}
        defaultValue={defaultValue}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={message === undefined ? undefined : messageId}
      >
        {choices.map((choice) => {
          const item = (
            <RadioGroupItem
              id={`${id}-${choice.value}`}
              value={choice.value}
              disabled={choice.value === disabledValue}
            />
          );

          return (
            <div key={choice.value} className="flex items-start gap-2">
              {choice.value === focusedValue ? (
                <Force state="focus">{item}</Force>
              ) : (
                item
              )}
              <Label htmlFor={`${id}-${choice.value}`} className="leading-4">
                {choice.label}
              </Label>
            </div>
          );
        })}
      </RadioGroup>
      {message === undefined ? null : (
        <p
          id={messageId}
          role="alert"
          className="text-xs text-destructive-text"
        >
          {message}
        </p>
      )}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="radio-group">
      <Guide
        use={[
          "Exactly one of two to five options, when each needs a line of explanation.",
          "A choice that takes effect when the person saves.",
        ]}
        avoid={[
          "Any number of options: use Checkbox.",
          "One setting that is on or off: use Switch.",
          "Choosing a view or mode: use Segmented control.",
          "Six or more options: use Select.",
        ]}
      />
      <Example
        source={radioGroupSource}
        note="Name the group with aria-label or aria-labelledby. Give each option a Label, and join its explanation with aria-describedby."
      >
        <RadioGroupExample />
      </Example>
      <Section
        title="States"
        note="An option has no hover or pressed style. Once one is chosen, the group cannot go back to having none."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="None chosen">
              <Choices label="Merge method, none chosen" />
            </Specimen>
            <Specimen label="One chosen">
              <Choices label="Merge method, one chosen" defaultValue="squash" />
            </Specimen>
            <Specimen label="Focus">
              <Choices
                label="Merge method, focus"
                defaultValue="squash"
                focusedValue="squash"
              />
            </Specimen>
            <Specimen label="One option disabled">
              <Choices
                label="Merge method, one disabled"
                defaultValue="squash"
                disabledValue="rebase"
              />
            </Specimen>
            <Specimen label="Group disabled">
              <Choices
                label="Merge method, disabled"
                defaultValue="squash"
                disabled
              />
            </Specimen>
            <Specimen label="Invalid">
              <Choices label="Merge method, invalid" invalid />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Error"
        note="Set aria-invalid on the group to draw the red borders. Join the message to the group with aria-describedby."
      >
        <Stage>
          <Choices
            label="Merge method, with an error"
            invalid
            message="Choose how to merge before you continue."
          />
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The circle stays 16 px. Its hit area grows on touch screens, so a tap near it still counts."
      >
        <Stage>
          <Choices label="Merge method, sizes" defaultValue="squash" />
        </Stage>
        <Facts
          columns={["Input", "Circle", "Hit area"]}
          rows={[
            ["Mouse", "16 px", "24 px"],
            ["Touch", "16 px", "44 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="Keep the label short and put detail in the line under it. A long label wraps."
      >
        <Stage>
          <div className="w-full max-w-64">
            <Choices
              label="Where to keep the worktree"
              choices={LONG_CHOICES}
              defaultValue="keep"
            />
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Enters the group at the chosen option, or at the first one if none is chosen. A second Tab leaves the group.",
            ],
            [
              "Arrow keys",
              "Up and Left go to the previous option, Down and Right to the next. The option is chosen as focus reaches it. Past the last, focus goes back to the first.",
            ],
            ["Space", "Chooses the focused option."],
            ["Return", "Nothing."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
