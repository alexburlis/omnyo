import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { EmptyState } from "@omnyo/shared-ui/empty-state";
import { Icon, ICON_NAMES } from "@omnyo/shared-ui/icon";
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { SearchField } from "@omnyo/shared-ui/search-field";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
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
import { IconExample } from "../../../.ladle/catalog/examples/icon";
import iconSource from "../../../.ladle/catalog/examples/icon.tsx?raw";

export default {
  title: "components/Icon",
};

const NAMES = [...ICON_NAMES].sort((a, b) => a.localeCompare(b));

const DESTINATIONS = {
  inbox: "Inbox",
  agents: "Chats",
  bots: "Bots",
  team: "Team",
  work: "Tasks",
  canvas: "Canvas",
  skills: "Skills",
  storage: "Storage",
  tools: "Tools",
} satisfies Record<keyof typeof NAVIGATION_ICONS, string>;

export function Overview() {
  return (
    <CatalogPage id="icon">
      <Guide
        use={[
          "Any glyph in the interface, picked by name from the list below.",
          "Inside a Button, next to its label or alone.",
          "A small status mark beside text.",
        ]}
        avoid={[
          "A plugin's own icon, which may be an image: use Avatar, plugin icon.",
          "A picture, logo or photo: use an img.",
          "A confirmation that a task finished: use Success check.",
        ]}
      />
      <Example
        source={iconSource}
        note="An icon says nothing to a screen reader unless you name it. Hide it when text sits beside it, and name the button when it has no text."
      >
        <IconExample />
      </Example>
      <Section
        title="Navigation icons"
        note="Use NAVIGATION_ICONS for these destinations. The same glyph follows each destination from the sidebar to the panel header."
      >
        <Stage surface="sidebar">
          <SpecimenGrid minWidth="8rem">
            {Object.entries(NAVIGATION_ICONS).map(([id, name]) => (
              <Specimen
                key={id}
                label={DESTINATIONS[id as keyof typeof DESTINATIONS]}
              >
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Icon name={name} className="size-5" aria-hidden="true" />
                  <code className="text-xs">{name}</code>
                </div>
              </Specimen>
            ))}
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Find an icon"
        note="Every name that Icon accepts. Type to filter, then pass the name as it is written."
      >
        <IconGrid />
      </Section>
      <Section
        title="Drawing size"
        note="An icon with no size class draws 24 px. Inside a Button the button sets it for you, so leave the class off there."
      >
        <Stage>
          <SpecimenGrid minWidth="6rem">
            <Specimen label="size-3.5, 14 px: beside small text">
              <Icon name="Info" className="size-3.5" aria-hidden="true" />
            </Specimen>
            <Specimen label="size-4, 16 px: in a Button">
              <Icon name="Info" className="size-4" aria-hidden="true" />
            </Specimen>
            <Specimen label="size-5, 20 px: in an empty state">
              <Icon name="Info" className="size-5" aria-hidden="true" />
            </Specimen>
            <Specimen label="No class, 24 px">
              <Icon name="Info" aria-hidden="true" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <Facts
          columns={["Where", "Size"]}
          rows={[
            ["Button, every size except xs and icon-xs", "16 px"],
            ["Button, xs and icon-xs", "14 px"],
          ]}
        />
      </Section>
      <Section
        title="Names"
        note="Choose by whether text sits beside the icon."
      >
        <Facts
          columns={["The icon is", "Do this"]}
          rows={[
            [
              "Beside a text label",
              "Pass aria-hidden to the Icon. The label is the name.",
            ],
            [
              "The only thing in a button",
              "Pass aria-label to the Button, and aria-hidden to the Icon.",
            ],
            [
              "On its own, and it means something",
              "Pass aria-label to the Icon. It becomes an image with that name.",
            ],
          ]}
        />
        <Stage>
          <TooltipProvider>
            <SpecimenGrid minWidth="12rem">
              <Specimen label="Icon-only button with a tooltip. Hover it.">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Expand right panel"
                    >
                      <Icon name="Maximize2" aria-hidden="true" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Expand right panel</TooltipContent>
                </Tooltip>
              </Specimen>
              <Specimen label="Icon with its own name">
                <Icon
                  name="CircleCheck"
                  aria-label="Tests passed"
                  className="size-4 text-success-foreground"
                />
              </Specimen>
            </SpecimenGrid>
          </TooltipProvider>
        </Stage>
      </Section>
      <Section
        title="A name that does not exist"
        note="An unknown name draws Zap, or the name you pass as fallback. Check the spelling against the list."
      >
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label='name="NoSuchIcon"'>
              <Icon name="NoSuchIcon" className="size-5" aria-hidden="true" />
            </Specimen>
            <Specimen label='name="NoSuchIcon" fallback="Folder"'>
              <Icon
                name="NoSuchIcon"
                fallback="Folder"
                className="size-5"
                aria-hidden="true"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
    </CatalogPage>
  );
}

function IconGrid() {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const names = NAMES.filter((name) => name.toLowerCase().includes(needle));

  return (
    <>
      <SearchField
        aria-label="Search icons"
        placeholder="Search icons"
        value={query}
        onValueChange={setQuery}
        clearOnEscape
        className="max-w-xs"
      />
      <p role="status" className="text-xs text-muted-foreground">
        {names.length} of {NAMES.length} names
      </p>
      <Stage>
        {names.length === 0 ? (
          <EmptyState icon="Search" message={`No icon name has “${query}”.`} />
        ) : (
          <ul
            className="grid gap-x-3 gap-y-4"
            style={{
              gridTemplateColumns:
                "repeat(auto-fill, minmax(min(100%, 8.5rem), 1fr))",
            }}
          >
            {names.map((name) => (
              <li
                key={name}
                className="flex min-w-0 flex-col items-start gap-1.5"
              >
                <Icon name={name} className="size-5" aria-hidden="true" />
                <code className="max-w-full truncate font-mono text-xs text-muted-foreground">
                  {name}
                </code>
              </li>
            ))}
          </ul>
        )}
      </Stage>
    </>
  );
}
