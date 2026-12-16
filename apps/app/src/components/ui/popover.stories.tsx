import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@omnyo/shared-ui/hover-card";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Guide,
  Section,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { PopoverExample } from "../../../.ladle/catalog/examples/popover";
import popoverSource from "../../../.ladle/catalog/examples/popover.tsx?raw";

export default { title: "components/Popover" };

export function Overview() {
  return (
    <CatalogPage id="popover">
      <Guide
        use={[
          "A few controls or details that belong to one button.",
          "Choices that should stay open while several are changed.",
        ]}
        avoid={[
          "A list of actions: use Dropdown menu.",
          "A name for an icon: use Tooltip.",
          "Anything that must be answered first: use Dialog.",
        ]}
      />
      <Example source={popoverSource}>
        <PopoverExample />
      </Example>
      <Section
        title="Open"
        note="It grows from its button and takes a panel width that fits its content."
      >
        <Frames story="components--popover--open" height={220} />
      </Section>
      <Section
        title="Hover card"
        note="Opens on hover and focus, for a preview of what a link leads to. It never holds the only way to do something, because touch has no hover."
      >
        <Stage>
          <HoverCard>
            <HoverCardTrigger asChild>
              <a href="#hover-card" className="text-sm underline">
                Design system library
              </a>
            </HoverCardTrigger>
            <HoverCardContent align="start" className="w-64 text-sm">
              <p className="font-medium text-foreground">
                Design system library
              </p>
              <p className="text-muted-foreground">
                Running for 12 minutes on Mac Pro
              </p>
            </HoverCardContent>
          </HoverCard>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Return or Space",
              "Opens it and moves focus to the first control.",
            ],
            ["Tab", "Moves through the controls and stays inside."],
            ["Esc", "Closes it and returns focus to the button."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Open() {
  return (
    <FrameBody>
      <PopoverExample defaultOpen />
    </FrameBody>
  );
}
