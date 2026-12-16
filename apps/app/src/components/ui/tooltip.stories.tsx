import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Kbd } from "@omnyo/shared-ui/kbd";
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
  FrameBody,
  Frames,
  Guide,
  Section,
} from "../../../.ladle/catalog/catalog-page";
import { TooltipExample } from "../../../.ladle/catalog/examples/tooltip";
import tooltipSource from "../../../.ladle/catalog/examples/tooltip.tsx?raw";

export default { title: "components/Tooltip" };

export function Overview() {
  return (
    <CatalogPage id="tooltip">
      <Guide
        use={[
          "Naming a button that shows only an icon, for people using a mouse.",
          "Adding the shortcut to that name.",
        ]}
        avoid={[
          "Anything a person needs to finish a task: put it in a label or in text on the page.",
          "Text with a link or a button in it: use Popover.",
          "A shortcut on its own: use Keyboard hint.",
          "A preview of a link: use the hover card in Popover.",
        ]}
      />
      <Example
        source={tooltipSource}
        note="A tooltip needs a TooltipProvider above it. The example brings its own so it works alone. The app already has one at its root, so leave it out there. Give the button an aria-label with the same words: the tooltip is not its name, and without the label a screen reader has none. Hover a button and wait."
      >
        <TooltipExample />
      </Example>
      <Section
        title="Open"
        note="It sits next to its control, 6 px away, and moves to the other side when there is no room. It is as wide as its text, up to 20 rem, and then wraps. A tooltip never takes focus."
      >
        <Frames story="components--tooltip--open" height={160} />
      </Section>
      <Section
        title="Shortcut and long text"
        note="Put the shortcut after the name, in Kbd. It is hidden on touch screens. Text that is longer than 20 rem wraps, as in the second tooltip. If a tooltip wraps, it probably holds more than a name: move the rest into the page."
      >
        <Frames story="components--tooltip--details" height={240} />
      </Section>
      <Section
        title="When it appears"
        note="Touch has no hover and a tap does not open a tooltip, so a tooltip is never the only place for anything."
      >
        <Facts
          columns={["Input", "What happens"]}
          rows={[
            ["Pointer rests on the control", "Opens after 700 ms."],
            [
              "Pointer moves to another tooltip control",
              "Opens at once, if it moves within 500 ms of the last one closing.",
            ],
            ["Keyboard focus reaches the control", "Opens at once."],
            ["Pointer moves onto the tooltip", "It stays open."],
            ["Pointer leaves, a press, focus leaves or Esc", "Closes."],
            ["Touch", "Never opens."],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves focus to the control. Its tooltip opens at once."],
            ["Esc", "Closes the tooltip. Focus stays on the control."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

/** The Tablet and Phone frames stand for a touch screen, where a tooltip never opens. */
function isTouchFrame(): boolean {
  return /[?&]frame=(tablet|phone)\b/.test(window.location.search);
}

function TouchNote() {
  return (
    <p className="text-xs text-muted-foreground">
      A touch screen never opens a tooltip.
    </p>
  );
}

export function Open() {
  const isTouch = isTouchFrame();

  return (
    <FrameBody>
      <div className="flex flex-col items-center gap-3">
        <TooltipExample defaultOpen={!isTouch} />
        {isTouch ? <TouchNote /> : null}
      </div>
    </FrameBody>
  );
}

export function Details() {
  const isTouch = isTouchFrame();

  return (
    <FrameBody>
      <TooltipProvider>
        <div className="flex flex-col gap-16">
          {isTouch ? <TouchNote /> : null}
          <Tooltip defaultOpen={!isTouch}>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Toggle sidebar">
                <Icon name="PanelLeft" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              Toggle sidebar <Kbd variant="soft">⌘B</Kbd>
            </TooltipContent>
          </Tooltip>
          <Tooltip defaultOpen={!isTouch}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Open in a new tab beside this one"
              >
                <Icon name="Columns2" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              Open this thread in a new tab beside the one you are in now, and
              keep this one where it is
            </TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>
    </FrameBody>
  );
}
