import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Force,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { SelectExample } from "../../../.ladle/catalog/examples/select";
import selectSource from "../../../.ladle/catalog/examples/select.tsx?raw";

export default { title: "components/Select" };

const BRANCHES = [
  "main",
  "release/1.0",
  "feat/design-system-library-and-catalog-pages",
  "feat/queue-timeouts",
  "fix/copy-button-label",
  "fix/sidebar-scroll",
  "chore/update-deps",
  "chore/oxlint-rules",
  "docs/plugin-authoring",
  "perf/diff-worker-pool",
  "refactor/picker-search",
  "test/segmented-control",
] as const;

const OLD_RELEASES = Array.from(
  { length: 10 },
  (_, index) => `release/0.${index + 1}`,
);

function MachineSelect({
  defaultValue,
  size,
  disabled,
  invalid,
}: {
  defaultValue?: string;
  size?: "default" | "sm";
  disabled?: boolean;
  invalid?: boolean;
}) {
  return (
    <Select defaultValue={defaultValue} disabled={disabled}>
      <SelectTrigger
        aria-label="Machine"
        aria-invalid={invalid}
        size={size}
        className="w-44"
      >
        <SelectValue placeholder="Choose a machine" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="mac-studio">Mac Studio</SelectItem>
        <SelectItem value="fedora-tower">Fedora tower</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function Overview() {
  return (
    <CatalogPage id="select">
      <Guide
        use={[
          "Choosing one value from a short, fixed list in a form, such as a machine or a provider.",
          "A list where each choice is a word or two.",
        ]}
        avoid={[
          "A list long enough to need a search box: use Command list.",
          "Two to five views of the same thing: use Segmented control.",
          "Running an action: use Dropdown menu.",
          "Turning on several options: use Checkbox.",
        ]}
      />
      <Example
        source={selectSource}
        note="Give the trigger an id and the Label a matching htmlFor. Put options in SelectGroup with a SelectLabel when the list has natural sections."
      >
        <SelectExample />
      </Example>
      <Section
        title="Open"
        note="The list opens under the trigger and is never narrower than it. The chosen row has a check. A disabled row is dimmed and skipped. On a phone the list opens as a sheet from the bottom."
      >
        <Frames story="components--select--open" height={270} />
      </Section>
      <Section title="States">
        <Stage>
          <SpecimenGrid minWidth="11rem">
            <Specimen label="Chosen">
              <MachineSelect defaultValue="mac-studio" />
            </Specimen>
            <Specimen label="Nothing chosen">
              <MachineSelect />
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus">
                <MachineSelect defaultValue="mac-studio" />
              </Force>
            </Specimen>
            <Specimen label="Invalid">
              <MachineSelect invalid />
            </Specimen>
            <Specimen label="Disabled">
              <MachineSelect defaultValue="mac-studio" disabled />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch height. Rows in the phone sheet are at least 44 px tall."
      >
        <Stage>
          <SpecimenGrid minWidth="11rem">
            <Specimen label="default">
              <MachineSelect defaultValue="mac-studio" />
            </Specimen>
            <Specimen label="sm">
              <MachineSelect defaultValue="mac-studio" size="sm" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <Facts
          columns={["Size", "Mouse", "Touch", "Where"]}
          rows={[
            [
              "default",
              "28 px",
              "36 px, 40 px on a phone",
              "Forms and dialogs",
            ],
            ["sm", "24 px", "36 px", "Tight toolbars and side panels"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long value is cut to one line inside the trigger. In the list, a long option widens the list, and a tall list scrolls."
      >
        <Stage>
          <Select defaultValue="feat/design-system-library-and-catalog-pages">
            <SelectTrigger aria-label="Base branch" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BRANCHES.map((branch) => (
                <SelectItem key={branch} value={branch}>
                  {branch}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Stage>
        <Frames story="components--select--long-list" height={460} />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves to the trigger. The focus ring shows only for keys.",
            ],
            [
              "Return, Space, Up or Down",
              "Opens the list on the trigger, with the chosen row focused.",
            ],
            [
              "Up and Down",
              "Move through the rows. Disabled rows are skipped.",
            ],
            ["Home and End", "Jump to the first or last row."],
            [
              "A letter",
              "Jumps to the next row that starts with what you type.",
            ],
            ["Return or Space", "Chooses the focused row and closes the list."],
            ["Esc", "Closes the list and returns focus to the trigger."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Open() {
  return (
    <FrameBody>
      <SelectExample defaultOpen />
    </FrameBody>
  );
}

export function LongList() {
  return (
    <FrameBody>
      <div className="w-44">
        <Select defaultOpen defaultValue="main">
          <SelectTrigger aria-label="Base branch">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[...BRANCHES, ...OLD_RELEASES].map((branch) => (
              <SelectItem key={branch} value={branch}>
                {branch}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </FrameBody>
  );
}
