import { useId, useRef, type ComponentProps, type ReactNode } from "react";
import { CONTEXT_CARD_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
  PromptStackChevron,
  PromptStackCollapseRow,
  PromptStackCountSlot,
  PromptStackHoverChevron,
  PromptStackPeekLayers,
} from "@omnyo/shared-ui/prompt-stack-disclosure";
import {
  CatalogPage,
  Example,
  Facts,
  Force,
  Guide,
  Section,
  Specimen,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { PromptStackExample } from "../../../.ladle/catalog/examples/prompt-stack-disclosure";
import promptStackSource from "../../../.ladle/catalog/examples/prompt-stack-disclosure.tsx?raw";

export default { title: "components/Prompt stack disclosure" };

type ForceState = ComponentProps<typeof Force>["state"];

const ROW_CLASS =
  "flex min-h-8 w-full min-w-0 items-center gap-1.5 px-3.5 text-xs text-foreground";

const TRIGGER_CLASS = cn(
  ROW_CLASS,
  "hover:bg-background/80",
  INSET_FOCUS_RING_CLASS,
  PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
);

function Command({ text }: { text: string }) {
  return (
    <>
      <Icon
        name="Terminal"
        className="size-3.5 shrink-0 text-subtle-foreground"
        aria-hidden="true"
      />
      <span className="min-w-0 truncate font-mono">{text}</span>
    </>
  );
}

function Column({ children }: { children: ReactNode }) {
  return <div className="w-96 max-w-full">{children}</div>;
}

/** A row that opens the stack. `trailing` is the part under test. */
function TriggerRow({
  text = "pnpm test --watch",
  trailing,
  force,
}: {
  text?: string;
  trailing: ReactNode;
  force?: ForceState;
}) {
  const button = (
    <button
      type="button"
      aria-expanded="false"
      aria-label={`${text}. Show more`}
      className={TRIGGER_CLASS}
    >
      <Command text={text} />
      {trailing}
    </button>
  );

  return (
    <div className={cn(CONTEXT_CARD_CLASS, "overflow-hidden")}>
      {force === undefined ? button : <Force state={force}>{button}</Force>}
    </div>
  );
}

function FoldedStack({
  hidden,
  text,
  force,
}: {
  hidden: number;
  text?: string;
  force?: ForceState;
}) {
  return (
    <PromptStackPeekLayers hiddenCount={hidden}>
      <TriggerRow
        text={text}
        force={force}
        trailing={<PromptStackCountSlot count={hidden} />}
      />
    </PromptStackPeekLayers>
  );
}

const OPEN_COMMANDS = ["pnpm test --watch", "pnpm dev:web"] as const;

function OpenStack({ force }: { force?: ForceState }) {
  const listId = useId();
  const collapseRef = useRef<HTMLButtonElement>(null);

  const collapse = (
    <PromptStackCollapseRow
      buttonRef={collapseRef}
      className="mt-1"
      controlsId={listId}
      label="Collapse 2 commands"
      onCollapse={() => {}}
    />
  );

  return (
    <div className="flex flex-col">
      <div id={listId} className="flex flex-col gap-2">
        {OPEN_COMMANDS.map((text) => (
          <div key={text} className={cn(CONTEXT_CARD_CLASS, ROW_CLASS)}>
            <Command text={text} />
          </div>
        ))}
      </div>
      {force === undefined ? collapse : <Force state={force}>{collapse}</Force>}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="prompt-stack-disclosure">
      <Guide
        use={[
          "A list of related items above the composer, such as running commands, todos or workflows, that should take one row until someone opens it.",
          "Hinting at hidden rows with layers behind the card and a +N count.",
        ]}
        avoid={[
          "A titled group on a page or panel that folds: use Section.",
          "Content that opens over the page: use Popover.",
          "Browsing a long list: use Resource list.",
        ]}
      />
      <Example
        source={promptStackSource}
        note="The module gives you the parts, and you draw the rows. Press the row to open the stack. useDisclosureFocusHandoff moves focus to the collapse row on open and back to the row on close."
      >
        <Column>
          <PromptStackExample />
        </Column>
      </Example>
      <Section
        title="Variants"
        note="Pick the trailing part by how many rows are hidden and by how loud the control should be."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Folded stack, two more: layers and a +2 count">
            <Column>
              <FoldedStack hidden={2} />
            </Column>
          </Specimen>
          <Specimen label="Folded stack, one more: one layer and a +1 count">
            <Column>
              <FoldedStack hidden={1} />
            </Column>
          </Specimen>
          <Specimen label="One row that opens a body: a chevron that is always shown">
            <Column>
              <TriggerRow
                trailing={<PromptStackChevron isExpanded={false} />}
              />
            </Column>
          </Specimen>
          <Specimen label="Same, with a chevron that shows on hover and focus. Touch screens never show it">
            <Column>
              <TriggerRow
                trailing={<PromptStackHoverChevron isExpanded={false} />}
              />
            </Column>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="States"
        note="Hover shows the chevron and shades the row a little toward the page colour. Focus draws a ring inside the row. When a row is open, its chevron is removed and the collapse row takes its place at the bottom."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Row, hover">
            <Column>
              <TriggerRow
                force="hover"
                trailing={<PromptStackHoverChevron isExpanded={false} />}
              />
            </Column>
          </Specimen>
          <Specimen label="Row, focus">
            <Column>
              <TriggerRow
                force="focus"
                trailing={<PromptStackChevron isExpanded={false} />}
              />
            </Column>
          </Specimen>
          <Specimen label="Open, with the collapse row at rest">
            <Column>
              <OpenStack />
            </Column>
          </Specimen>
          <Specimen label="Open, collapse row on hover">
            <Column>
              <OpenStack force="hover" />
            </Column>
          </Specimen>
          <Specimen label="Open, collapse row on focus">
            <Column>
              <OpenStack force="focus" />
            </Column>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="Truncate the text of a row. The count slot keeps its width, so the +N stays visible."
      >
        <Stage>
          <Specimen label="A long command, in a narrow column">
            <div className="w-64 max-w-full">
              <FoldedStack
                hidden={2}
                text="docker compose -f deploy/compose.staging.yml up --build"
              />
            </div>
          </Specimen>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves to the row, then to the collapse row once it is open.",
            ],
            [
              "Return or Space",
              "Opens the stack from the row, or folds it from the collapse row.",
            ],
          ]}
        />
        <p className="max-w-2xl text-sm text-muted-foreground">
          After a press, focus goes to the collapse row when the stack opens and
          back to the row when it folds.
        </p>
      </Section>
    </CatalogPage>
  );
}
