import { useId } from "react";
import { Input } from "@omnyo/shared-ui/input";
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
import { TextFieldExample } from "../../../.ladle/catalog/examples/text-field";
import textFieldSource from "../../../.ladle/catalog/examples/text-field.tsx?raw";

export default { title: "components/Text field" };

const LONG_PATH =
  "~/worktrees/omnyo/design-system/apps/app/src/components/ui/text-field.stories.tsx";

function MessageField({ isInvalid }: { isInvalid: boolean }) {
  const id = useId();
  const messageId = `${id}-message`;

  return (
    <div className="flex w-full flex-col gap-1.5">
      <Label htmlFor={id}>Server address</Label>
      <Input
        id={id}
        defaultValue={isInvalid ? "omnyo studio" : "https://studio.example.com"}
        aria-invalid={isInvalid}
        aria-describedby={messageId}
      />
      {isInvalid ? (
        <p
          id={messageId}
          role="alert"
          className="text-xs text-destructive-text"
        >
          Enter an address that starts with https://.
        </p>
      ) : (
        <p id={messageId} className="text-xs text-muted-foreground">
          The address of the machine that runs your chats.
        </p>
      )}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="text-field">
      <Guide
        use={[
          "One line of free text, such as a name, a branch, a path or an address.",
          "A value that is checked as it is typed or when the field loses focus.",
        ]}
        avoid={[
          "Several lines: use Text area.",
          "Filtering a list next to the field: use Search field.",
          "Choosing from a known list: use Select.",
        ]}
      />
      <Example
        source={textFieldSource}
        note="Give every field a Label. Join its help text or error to it with aria-describedby, and show the error in place of the help text."
      >
        <TextFieldExample />
      </Example>
      <Section
        title="Help text and error"
        note="Set aria-invalid on the field. It draws the red border, and screen readers read the message with the field."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Help text">
              <MessageField isInvalid={false} />
            </Specimen>
            <Specimen label="Error replaces it">
              <MessageField isInvalid />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="States"
        note="A field has no hover style. A read-only field has a filled background and a faint edge, so it does not invite typing. Its text stays dark, because people still read and copy it."
      >
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label="Rest">
              <Input aria-label="Rest" placeholder="Branch name" />
            </Specimen>
            <Specimen label="Filled">
              <Input
                aria-label="Filled"
                defaultValue="feat/design-system-library"
              />
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus">
                <Input
                  aria-label="Focus"
                  defaultValue="feat/design-system-library"
                />
              </Force>
            </Specimen>
            <Specimen label="Disabled">
              <Input
                aria-label="Disabled"
                defaultValue="feat/design-system-library"
                disabled
              />
            </Specimen>
            <Specimen label="Read-only">
              <Input
                aria-label="Read-only"
                defaultValue="feat/design-system-library"
                readOnly
              />
            </Specimen>
            <Specimen label="Invalid">
              <Input
                aria-label="Invalid"
                defaultValue="design system"
                aria-invalid="true"
              />
            </Specimen>
            <Specimen label="Invalid, focused">
              <Force state="focus">
                <Input
                  aria-label="Invalid, focused"
                  defaultValue="design system"
                  aria-invalid="true"
                />
              </Force>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The field grows on touch screens. Choose Tablet or Phone above to see it."
      >
        <Stage>
          <div className="w-full max-w-sm">
            <Input aria-label="Branch name" defaultValue="release/1.0.368" />
          </div>
        </Stage>
        <Facts
          columns={["Device", "Height", "Text"]}
          rows={[
            ["Mouse", "28 px", "14 px"],
            ["Tablet", "36 px", "16 px"],
            ["Phone", "40 px", "16 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long value stays on one line and scrolls inside the field. Show the whole value somewhere else if people need to read it."
      >
        <Stage>
          <div className="w-full max-w-64">
            <Input aria-label="Worktree path" defaultValue={LONG_PATH} />
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves focus to the field and selects its text."],
            ["Return", "Submits the form around the field, if there is one."],
            [
              "Esc",
              "Nothing in the field. In a dialog, Esc closes the dialog.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
