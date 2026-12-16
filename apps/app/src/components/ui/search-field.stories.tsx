import { useState, type ReactNode } from "react";
import { Card } from "@omnyo/shared-ui/card";
import { SearchField } from "@omnyo/shared-ui/search-field";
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
import { SearchFieldExample } from "../../../.ladle/catalog/examples/search-field";
import searchFieldSource from "../../../.ladle/catalog/examples/search-field.tsx?raw";

export default { title: "components/Search field" };

const LONG_QUERY =
  "flaky authentication test in the login flow on the staging mac";

function Search({
  label,
  initial = "",
  surface,
  busy,
  disabled,
  clearOnEscape,
}: {
  label: string;
  initial?: string;
  surface?: "plain" | "raised" | "recessed";
  busy?: boolean;
  disabled?: boolean;
  clearOnEscape?: boolean;
}) {
  const [value, setValue] = useState(initial);

  return (
    <SearchField
      aria-label={label}
      placeholder="Search chats"
      value={value}
      onValueChange={setValue}
      surface={surface}
      busy={busy}
      disabled={disabled}
      clearOnEscape={clearOnEscape}
    />
  );
}

function Surface({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{title}.</span> {note}
      </p>
      {children}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="search-field">
      <Guide
        use={[
          "Filtering a list, a table or a board next to the field.",
          "Searching a page, with results that arrive from a server.",
        ]}
        avoid={[
          "Choosing from a long list with the keyboard: use Command list.",
          "One line of text in a form: use Text field.",
          "Choosing from a short known list: use Select.",
        ]}
      />
      <Example
        source={searchFieldSource}
        note="The field has no label, so aria-label is required. It shows a clear button once it has text."
      >
        <SearchFieldExample />
      </Example>
      <Section
        title="Surfaces"
        note="Pick the surface by what the field sits on. Each one is shown on its own background, empty and with text."
      >
        <div className="flex flex-col gap-6">
          <Surface
            title="Plain"
            note="On the page or in a popover. This is the default."
          >
            <Stage className="flex max-w-xs flex-col gap-3">
              <Search label="Plain, empty" />
              <Search label="Plain, filled" initial="auth" />
            </Stage>
          </Surface>
          <Surface
            title="Raised"
            note="On a grouped or tinted background, such as a recessed Card. It fills the field so the tint does not show through."
          >
            <Stage>
              <Card
                variant="recessed"
                className="flex max-w-xs flex-col gap-3 p-4"
              >
                <Search label="Raised, empty" surface="raised" />
                <Search
                  label="Raised, filled"
                  surface="raised"
                  initial="auth"
                />
              </Card>
            </Stage>
          </Surface>
          <Surface
            title="Recessed"
            note="In a sidebar. It has no border and looks pressed in."
          >
            <Stage surface="sidebar" className="flex max-w-xs flex-col gap-3">
              <Search label="Recessed, empty" surface="recessed" />
              <Search
                label="Recessed, filled"
                surface="recessed"
                initial="auth"
              />
            </Stage>
          </Surface>
        </div>
      </Section>
      <Section
        title="States"
        note="Busy swaps the magnifier for a spinner and sets aria-busy. Use it while results for the current text are on their way. The clear button hides when the field is empty or disabled."
      >
        <Stage>
          <SpecimenGrid minWidth="13rem">
            <Specimen label="Rest">
              <Search label="Rest" />
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus" target="input">
                <Search label="Focus" />
              </Force>
            </Specimen>
            <Specimen label="Filled">
              <Search label="Filled" initial="release 1.0.368" />
            </Specimen>
            <Specimen label="Busy">
              <Search label="Busy" initial="release" busy />
            </Specimen>
            <Specimen label="Disabled">
              <Search label="Disabled" initial="release" disabled />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Escape"
        note="Escape normally closes the dialog or panel around a field, so clearOnEscape is off. Turn it on where the field is the main thing in the panel. The first Escape empties the field, and the next one reaches the panel. Click into each field and press Escape."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            <Specimen label="Off, the default">
              <Search label="Escape left alone" initial="auth" />
            </Specimen>
            <Specimen label="clearOnEscape">
              <Search label="Escape clears" initial="auth" clearOnEscape />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The field and its clear button grow on touch screens. Choose Tablet or Phone above to see them."
      >
        <Stage>
          <div className="w-full max-w-xs">
            <Search label="Search chats" initial="auth" />
          </div>
        </Stage>
        <Facts
          columns={["Device", "Field height", "Clear button", "Text"]}
          rows={[
            ["Mouse", "28 px", "20 px", "14 px"],
            ["Tablet", "36 px", "36 px", "16 px"],
            ["Phone", "40 px", "36 px", "16 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long query stays on one line. When the field is not focused it ends in an ellipsis."
      >
        <Stage>
          <div className="w-full max-w-48">
            <Search label="Long query" initial={LONG_QUERY} />
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the field, then to its clear button."],
            [
              "Esc",
              "With clearOnEscape, empties the field and stops there. Otherwise, or when the field is empty, it passes on to the dialog or panel around it.",
            ],
            [
              "Return or Space on Clear search",
              "Empties the field and moves focus back to it.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
