import { useState, type ComponentProps } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@omnyo/shared-ui/collapsible";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  CollapsibleSection,
  SectionHeader,
} from "@omnyo/shared-ui/section-header";
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { SectionExample } from "../../../.ladle/catalog/examples/section-header";
import sectionSource from "../../../.ladle/catalog/examples/section-header.tsx?raw";

export default {
  title: "components/Section header",
};

const CHATS = [
  "Polish the app",
  "Fix the relay reconnect",
  "Ship web update",
  "Rename the onboarding step",
  "Update the docs",
  "Answer the review comments",
  "Tidy branches",
  "Check the nightly build",
  "Move the changelog",
  "Retry the failed upload",
  "Fix the dark theme border",
  "Draft the release notes",
];

const BRANCHES = ["feat/relay-backoff", "fix/dark-border", "chore/changelog"];

function ChatRows({ names }: { names: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-px py-1">
      {names.map((name) => (
        <li
          key={name}
          className="flex h-8 items-center gap-2 px-2.5 text-sm text-foreground"
        >
          <Icon
            name="MessageSquare"
            aria-hidden="true"
            className="size-3.5 shrink-0 text-subtle-foreground"
          />
          <span className="min-w-0 truncate">{name}</span>
        </li>
      ))}
    </ul>
  );
}

function FoldingSection({
  defaultOpen,
  names,
  ...props
}: {
  defaultOpen: boolean;
  names: readonly string[];
} & Omit<
  ComponentProps<typeof CollapsibleSection>,
  "open" | "onOpenChange" | "children"
>) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <CollapsibleSection {...props} open={isOpen} onOpenChange={setIsOpen}>
      <ChatRows names={names} />
    </CollapsibleSection>
  );
}

export function Overview() {
  return (
    <CatalogPage id="section-header">
      <Guide
        use={[
          "A title over a group of rows, with a count and an action.",
          "A group that can fold away, such as Ready to archive, or advanced options in a form.",
          "A reveal with a trigger of your own, such as Show more: use Collapsible.",
        ]}
        avoid={[
          "The title of a page or dialog: use a heading, or Dialog.",
          "Switching between views of one page: use Tabs.",
          "Content that someone needs to see to finish the task: leave it open.",
        ]}
      />
      <Example source={sectionSource} surface="sidebar">
        <SectionExample />
      </Example>
      <Section
        title="Which one"
        note="Three parts draw a header, and a primitive folds anything."
      >
        <Facts
          columns={["Part", "Use it for"]}
          rows={[
            ["SectionHeader", "A title that never folds."],
            [
              "CollapsibleSection",
              "A header and the content it folds. The usual choice.",
            ],
            [
              "CollapsibleSectionHeader",
              "Only the toggle row, when you lay the content out yourself. Pass controlsId so the button names what it controls.",
            ],
            [
              "Collapsible",
              "Hides anything behind a trigger you draw yourself.",
            ],
          ]}
        />
      </Section>
      <Section
        title="Variants"
        note="Pass countLabel with count. Without it a screen reader hears only the number."
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="SectionHeader, title and count">
            <SectionHeader
              className="w-full"
              title="Running"
              count={3}
              countLabel="3 chats"
            />
          </Specimen>
          <Specimen label="With a description and an action">
            <SectionHeader
              className="w-full"
              title="Waiting"
              count={2}
              countLabel="2 chats"
              description="Comes back by itself"
              actions={
                <Button size="xs" variant="ghost">
                  Cancel all
                </Button>
              }
            />
          </Specimen>
          <Specimen label="Title only">
            <SectionHeader className="w-full" title="Phases" />
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="States"
        note="A folded section hides its content from the keyboard and from screen readers, so Tab skips it."
      >
        <Stage surface="sidebar">
          <SpecimenGrid minWidth="14rem">
            <Specimen label="Open">
              <div className="w-full">
                <FoldingSection
                  defaultOpen
                  title="Running"
                  count={3}
                  countLabel="3 chats"
                  names={CHATS.slice(0, 3)}
                />
              </div>
            </Specimen>
            <Specimen label="Folded">
              <div className="w-full">
                <FoldingSection
                  defaultOpen={false}
                  title="Ready to archive"
                  count={4}
                  countLabel="4 chats"
                  names={CHATS.slice(3, 7)}
                />
              </div>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Collapsible"
        note="The primitive has no look of its own. Draw the trigger yourself. The content slides open and closed."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            <Specimen label="Closed">
              <Collapsible className="w-full">
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm">
                    Show 3 more branches
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="py-1 font-mono text-xs text-muted-foreground">
                    {BRANCHES.map((branch) => (
                      <li key={branch} className="px-3 py-1">
                        {branch}
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            </Specimen>
            <Specimen label="Open">
              <Collapsible className="w-full" defaultOpen>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm">
                    Show 3 more branches
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="py-1 font-mono text-xs text-muted-foreground">
                    {BRANCHES.map((branch) => (
                      <li key={branch} className="px-3 py-1">
                        {branch}
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section title="Sizes">
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            [
              "SectionHeader row",
              "At least 32 px high",
              "At least 32 px, or as tall as its action button",
            ],
            [
              "CollapsibleSection toggle, which sets its row height on touch",
              "28 px high",
              "40 px high",
            ],
            ["Action button, size xs", "20 px high", "36 px high"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long title or description is cut on one line. A long list makes the section as tall as the list. When it can be long, give contentClassName a max height and overflow-y-auto."
      >
        <Stage surface="sidebar" className="flex flex-col gap-4">
          <SectionHeader
            title="Rename the onboarding step and the welcome screen for new teams"
            description="Comes back by itself after the nightly build has finished"
            count={12}
            countLabel="12 chats"
            actions={
              <Button size="xs" variant="ghost">
                Cancel all
              </Button>
            }
          />
          <FoldingSection
            defaultOpen
            title="All chats"
            count={CHATS.length}
            countLabel={`${CHATS.length} chats`}
            contentClassName="max-h-48 overflow-y-auto"
            names={CHATS}
          />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the toggle, then to its actions."],
            [
              "Return or Space",
              "Folds or unfolds the section, and the chevron turns.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
