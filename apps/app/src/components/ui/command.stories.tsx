import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@omnyo/shared-ui/command";
import { Icon } from "@omnyo/shared-ui/icon";
import { OptionDisplay } from "@omnyo/shared-ui/option-display";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { CommandExample } from "../../../.ladle/catalog/examples/command";
import commandSource from "../../../.ladle/catalog/examples/command.tsx?raw";

export default { title: "components/Command" };

const LONG_LIST = [
  "main",
  "release/1.0",
  "feat/design-system-library-and-catalog-pages-for-every-shared-component",
  "feat/queue-timeouts",
  "fix/copy-button-label",
  "fix/sidebar-scroll",
  "fix/select-trigger-chevron",
  "chore/update-deps",
  "chore/oxlint-rules",
  "docs/plugin-authoring",
  "perf/diff-worker-pool",
  "refactor/picker-search",
  "refactor/segmented-control",
  "test/toggle-group",
] as const;

function BranchRow({
  name,
  checked = false,
  disabled = false,
}: {
  name: string;
  checked?: boolean;
  disabled?: boolean;
}) {
  return (
    <CommandItem
      value={name}
      disabled={disabled}
      aria-current={checked ? "true" : undefined}
    >
      <Icon name="GitBranch" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {checked ? <Icon name="Check" aria-hidden="true" /> : null}
    </CommandItem>
  );
}

function EmptyResult() {
  const [query, setQuery] = useState("hotfix");

  return (
    <Command label="Branches" className="w-72 border border-border">
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder="Search branches"
      />
      <CommandList>
        <CommandEmpty>No branches match.</CommandEmpty>
        <CommandGroup heading="All branches">
          <BranchRow name="main" />
          <BranchRow name="release/1.0" />
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

export function Overview() {
  return (
    <CatalogPage id="command">
      <Guide
        use={[
          "Choosing from a list long enough to need a search box, such as branches, projects or machines.",
          "A list that people drive from the keyboard.",
        ]}
        avoid={[
          "A short fixed list in a form: use Select.",
          "A few actions behind a button: use Dropdown menu.",
          "Switching between a few views: use Segmented control.",
        ]}
      />
      <Example
        source={commandSource}
        note="Type to filter. Rows match on their value, and on keywords if you pass them. Pass shouldFilter={false} to Command to filter the list yourself. In a picker, put the list inside PopoverContent with className p-0."
      >
        <CommandExample />
      </Example>
      <Section
        title="In a popover"
        note="This is how the pickers use it: a button opens a popover that holds the list. On a phone the popover becomes a sheet."
      >
        <Frames story="components--command--open" height={360} />
      </Section>
      <Section
        title="States"
        note="In this list main is at rest, feat/design-system-library is checked, fix/queue-timeouts is highlighted and release/1.0 is disabled. The highlight follows the pointer and the arrow keys. A checked row carries aria-current and a check."
      >
        <Stage>
          <Command
            label="Branches"
            value="fix/queue-timeouts"
            className="w-72 border border-border"
          >
            <CommandList>
              <CommandGroup heading="Branches">
                <BranchRow name="main" />
                <BranchRow name="feat/design-system-library" checked />
                <BranchRow name="fix/queue-timeouts" />
                <BranchRow name="release/1.0" disabled />
              </CommandGroup>
            </CommandList>
          </Command>
        </Stage>
      </Section>
      <Section
        title="Empty result"
        note="CommandEmpty shows when nothing matches what was typed. Say what was searched, in plain words."
      >
        <Stage>
          <EmptyResult />
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="A long label is cut to one line when the row has a truncating span. The list is 300 px tall at most and scrolls."
      >
        <Stage>
          <Command label="Branches" className="w-72 border border-border">
            <CommandInput placeholder="Search branches" />
            <CommandList>
              <CommandGroup heading="All branches">
                {LONG_LIST.map((name) => (
                  <BranchRow key={name} name={name} checked={name === "main"} />
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </Stage>
      </Section>
      <Section title="Parts" note="Import these from @omnyo/shared-ui/command.">
        <Facts
          columns={["Part", "What it is"]}
          rows={[
            ["Command", "The root. It owns the search text and the highlight."],
            ["CommandInput", "The search box, with a search icon."],
            ["CommandList", "The scrolling area for rows."],
            ["CommandGroup", "Rows under a small heading, set with heading."],
            [
              "CommandItem",
              "One row. value is what is matched, onSelect runs when it is chosen, disabled dims it.",
            ],
            ["CommandEmpty", "What shows when no row matches."],
            ["CommandSeparator", "A thin line between groups."],
            [
              "CommandShortcut",
              "Text at the end of a row, such as a shortcut.",
            ],
            [
              "CommandDialog",
              "The same list in a centred dialog, for a command palette.",
            ],
          ]}
        />
      </Section>
      <Section
        title="Read-only option"
        note="When there is nothing to choose, such as a single machine, show the value where the picker would be. A screen reader hears the label and the value, for example Machine: Mac Studio."
      >
        <Stage>
          <SpecimenGrid minWidth="11rem">
            <Specimen label="With an icon">
              <OptionDisplay
                label="Machine"
                value="Mac Studio"
                leading={
                  <Icon
                    name="Laptop"
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                }
              />
            </Specimen>
            <Specimen label="Long value in a narrow space">
              <div className="w-40 max-w-full">
                <OptionDisplay
                  label="Branch"
                  value="feat/design-system-library-and-catalog-pages"
                  leading={
                    <Icon
                      name="GitBranch"
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  }
                />
              </div>
            </Specimen>
            <Specimen label="Nothing to show">
              <OptionDisplay label="Machine" value="No machines" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <Facts
          columns={["Prop", "What it does"]}
          rows={[
            [
              "label",
              "Read by screen readers and used in the hover title. It is not drawn.",
            ],
            ["value", "What is drawn. It is cut to one line."],
            ["leading", "An icon or other node before the value."],
            [
              "compactValue",
              "A shorter value. The prompt box shows it in place of value when the box is narrow.",
            ],
            [
              "tooltip",
              "Replaces the hover title with a Tooltip and makes the display focusable.",
            ],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Any character",
              "Filters the rows and highlights the first match.",
            ],
            [
              "Down and Up",
              "Move the highlight. It stops at the first and last row.",
            ],
            ["Home and End", "Highlight the first or last row."],
            [
              "Alt with Down or Up",
              "Moves the highlight to the first row of the next or previous group.",
            ],
            ["Ctrl+N and Ctrl+P", "The same as Down and Up."],
            ["Return", "Chooses the highlighted row."],
            [
              "Esc",
              "Nothing in the list itself. The popover or dialog around it closes.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Open() {
  return (
    <FrameBody>
      <Popover defaultOpen>
        <PopoverTrigger asChild>
          <Button variant="outline">
            <Icon name="GitBranch" aria-hidden="true" />
            feat/design-system-library
            <Icon name="ChevronDown" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          mobileTitle="Branch"
          className="w-64 overflow-hidden p-0"
        >
          <Command label="Branches">
            <CommandInput placeholder="Search branches" />
            <CommandList>
              <CommandEmpty>No branches match.</CommandEmpty>
              <CommandGroup heading="Recent">
                <BranchRow name="feat/design-system-library" checked />
                <BranchRow name="fix/queue-timeouts" />
              </CommandGroup>
              <CommandGroup heading="All branches">
                <BranchRow name="main" />
                <BranchRow name="release/1.0" />
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </FrameBody>
  );
}
