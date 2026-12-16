import { Icon } from "@omnyo/shared-ui/icon";
import { ToggleGroup, ToggleGroupItem } from "@omnyo/shared-ui/toggle-group";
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
import { ToggleGroupExample } from "../../../.ladle/catalog/examples/toggle-group";
import toggleGroupSource from "../../../.ladle/catalog/examples/toggle-group.tsx?raw";

export default { title: "components/Toggle group" };

type Variant = "default" | "outline";

/** One item in its own group, so a single item can be held in a state. */
function OneItem({
  variant,
  isOn = false,
  isDisabled = false,
  state,
}: {
  variant: Variant;
  isOn?: boolean;
  isDisabled?: boolean;
  state?: "hover" | "focus";
}) {
  const item = (
    <ToggleGroupItem value="tools" disabled={isDisabled}>
      Tools
    </ToggleGroupItem>
  );

  return (
    <ToggleGroup
      type="multiple"
      variant={variant}
      aria-label="Show in the timeline"
      defaultValue={isOn ? ["tools"] : []}
    >
      {state === undefined ? item : <Force state={state}>{item}</Force>}
    </ToggleGroup>
  );
}

export function Overview() {
  return (
    <CatalogPage id="toggle-group">
      <Guide
        use={[
          'Options that can each be on or off, side by side, such as what the timeline shows (type="multiple").',
          'A choice where picking the one that is on again turns it off (type="single").',
        ]}
        avoid={[
          "Views where one must always be chosen: use Segmented control.",
          "A single setting that is on or off: use Switch.",
          "Options applied when a form is saved: use Checkbox.",
        ]}
      />
      <Example
        source={toggleGroupSource}
        note="The group needs an aria-label. In a multiple group, each item is a toggle button with aria-pressed."
      >
        <ToggleGroupExample />
      </Example>
      <Section
        title="Variants"
        note="default has no border and suits a row that already has a boundary. outline draws a border on each item, so it stands alone. Items are 36 px tall by default, 32 px with size sm and 40 px with size lg, and 4 px taller on a phone."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            {(["default", "outline"] as const).map((variant) => (
              <Specimen key={variant} label={variant}>
                <ToggleGroup
                  type="multiple"
                  variant={variant}
                  aria-label={`Show in the timeline, ${variant}`}
                  defaultValue={["tools"]}
                >
                  <ToggleGroupItem value="tools">Tools</ToggleGroupItem>
                  <ToggleGroupItem value="thinking">Thinking</ToggleGroupItem>
                  <ToggleGroupItem value="errors">Errors</ToggleGroupItem>
                </ToggleGroup>
              </Specimen>
            ))}
            <Specimen label='type="single": at most one on'>
              <ToggleGroup
                type="single"
                variant="outline"
                aria-label="Reasoning effort"
                defaultValue="medium"
              >
                <ToggleGroupItem value="low">Low</ToggleGroupItem>
                <ToggleGroupItem value="medium">Medium</ToggleGroupItem>
                <ToggleGroupItem value="high">High</ToggleGroupItem>
              </ToggleGroup>
            </Specimen>
            <Specimen label="Icons: give each item an aria-label">
              <ToggleGroup
                type="multiple"
                variant="outline"
                size="sm"
                aria-label="Editor options"
                defaultValue={["wrap"]}
              >
                <ToggleGroupItem
                  value="hidden"
                  aria-label="Show hidden files"
                  title="Show hidden files"
                >
                  <Icon name="Eye" aria-hidden="true" />
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="wrap"
                  aria-label="Wrap long lines"
                  title="Wrap long lines"
                >
                  <Icon name="TextWrap" aria-hidden="true" />
                </ToggleGroupItem>
              </ToggleGroup>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="States"
        note="Hover draws the same fill as On, so an item under the pointer can look on until the pointer leaves."
      >
        <Stage className="flex flex-col gap-6">
          {(["default", "outline"] as const).map((variant) => (
            <div key={variant} className="flex flex-col gap-3">
              <h3 className="text-sm font-medium text-foreground">{variant}</h3>
              <SpecimenGrid minWidth="4.5rem">
                <Specimen label="Off">
                  <OneItem variant={variant} />
                </Specimen>
                <Specimen label="On">
                  <OneItem variant={variant} isOn />
                </Specimen>
                <Specimen label="Hover">
                  <OneItem variant={variant} state="hover" />
                </Specimen>
                <Specimen label="Focus">
                  <OneItem variant={variant} state="focus" />
                </Specimen>
                <Specimen label="Disabled">
                  <OneItem variant={variant} isDisabled />
                </Specimen>
              </SpecimenGrid>
            </div>
          ))}
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="Items do not wrap their group. In a narrow space they squeeze their text, so add flex-wrap to the group, as the model menu does, and let items drop to the next line."
      >
        <Stage>
          <div className="w-56 max-w-full">
            <ToggleGroup
              type="multiple"
              variant="outline"
              size="sm"
              aria-label="Show in the timeline, wrapping"
              defaultValue={["subagents"]}
              className="flex-wrap justify-start"
            >
              <ToggleGroupItem value="tools">Tools</ToggleGroupItem>
              <ToggleGroupItem value="thinking">Thinking</ToggleGroupItem>
              <ToggleGroupItem value="subagents">
                Sub-agent chats
              </ToggleGroupItem>
              <ToggleGroupItem value="errors">Errors</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves into the group once, then out on the next press. The focus ring shows only for keys.",
            ],
            [
              "Left and Right",
              "Move focus to the next or previous item, and wrap at the ends. Up and Down do the same.",
            ],
            ["Home and End", "Move focus to the first or last item."],
            ["Return or Space", "Turns the focused item on or off."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
