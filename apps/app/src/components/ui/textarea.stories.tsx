import { useId } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { Textarea } from "@omnyo/shared-ui/textarea";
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
import { TextareaExample } from "../../../.ladle/catalog/examples/textarea";
import textareaSource from "../../../.ladle/catalog/examples/textarea.tsx?raw";

export default { title: "components/Textarea" };

const COMMIT_MESSAGE =
  "Fix the flaky auth test\n\nThe test read the session before the login request finished. It now waits for the redirect.";

const LONG_LOG = Array.from(
  { length: 12 },
  (_, index) => `Step ${index + 1}: run the migration on staging-mac`,
).join("\n");

const LONG_URL =
  "https://github.com/example-org/omnyo/pull/181/files#diff-4f2a9c0d7e1b3a58c6d0e9f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5";

function MessageField({ isInvalid }: { isInvalid: boolean }) {
  const id = useId();
  const messageId = `${id}-message`;

  return (
    <div className="flex w-full flex-col gap-1.5">
      <Label htmlFor={id}>Instructions</Label>
      <Textarea
        id={id}
        rows={3}
        defaultValue={isInvalid ? "" : "Run the tests before you push."}
        placeholder="What should the agent do?"
        aria-invalid={isInvalid}
        aria-describedby={messageId}
      />
      {isInvalid ? (
        <p
          id={messageId}
          role="alert"
          className="text-xs text-destructive-text"
        >
          Write the instructions before you start the chat.
        </p>
      ) : (
        <p id={messageId} className="text-xs text-muted-foreground">
          The agent reads this before it starts.
        </p>
      )}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="textarea">
      <Guide
        use={[
          "Text that can run over several lines: a message, notes, instructions or pasted output.",
        ]}
        avoid={[
          "One line: use Text field.",
          "Writing to an agent in a chat: use the composer, which has its own text area.",
        ]}
      />
      <Example
        source={textareaSource}
        note="Wire the label, help text and error the same way as a Text field."
      >
        <TextareaExample />
      </Example>
      <Section
        title="Help text and error"
        note="Set aria-invalid on the field and show the error in place of the help text."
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
        note="A text area has no hover style and is at least 60 px tall. On touch screens its text is 16 px instead of 14 px. A read-only one is filled like a read-only Text field."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            <Specimen label="Rest">
              <Textarea aria-label="Rest" rows={5} placeholder="Notes" />
            </Specimen>
            <Specimen label="Filled">
              <Textarea
                aria-label="Filled"
                rows={5}
                defaultValue={COMMIT_MESSAGE}
              />
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus">
                <Textarea
                  aria-label="Focus"
                  rows={5}
                  defaultValue={COMMIT_MESSAGE}
                />
              </Force>
            </Specimen>
            <Specimen label="Disabled">
              <Textarea
                aria-label="Disabled"
                rows={5}
                defaultValue={COMMIT_MESSAGE}
                disabled
              />
            </Specimen>
            <Specimen label="Read-only">
              <Textarea
                aria-label="Read-only"
                rows={5}
                defaultValue={COMMIT_MESSAGE}
                readOnly
              />
            </Specimen>
            <Specimen label="Invalid">
              <Textarea
                aria-label="Invalid"
                rows={5}
                placeholder="Notes"
                aria-invalid="true"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="Text wraps, even a link with no spaces. When it is taller than the box, the box scrolls."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="A long link">
              <Textarea
                aria-label="A long link"
                rows={3}
                defaultValue={LONG_URL}
              />
            </Specimen>
            <Specimen label="More lines than fit">
              <Textarea
                aria-label="More lines than fit"
                rows={3}
                defaultValue={LONG_LOG}
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves focus to the field."],
            ["Return", "Starts a new line. It does not submit a form."],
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
