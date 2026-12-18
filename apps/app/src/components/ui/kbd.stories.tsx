import { Button } from "@omnyo/shared-ui/button";
import { Kbd } from "@omnyo/shared-ui/kbd";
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
import { KbdExample } from "../../../.ladle/catalog/examples/kbd";
import kbdSource from "../../../.ladle/catalog/examples/kbd.tsx?raw";

export default { title: "components/Kbd" };

export function Overview() {
  return (
    <CatalogPage id="kbd">
      <Guide
        use={[
          "Showing the shortcut of a button or row, next to its label.",
          "A hint line at the foot of a panel, such as Esc to close.",
        ]}
        avoid={[
          "Naming an icon-only control: use Tooltip.",
          "The shortcut column in a menu: Dropdown menu has its own slot for it.",
          "Anything a person must read on a phone: the hint is hidden there.",
        ]}
      />
      <Example
        source={kbdSource}
        note="The hint is decoration. The control carries the shortcut in aria-keyshortcuts, and the Kbd is hidden from screen readers. Choose Phone above and the hints disappear."
      >
        <KbdExample />
      </Example>
      <Section
        title="Variants"
        note="Use one Kbd per shortcut, with its symbols together, such as ⌘⇧P. On Phone the specimens below show only their labels, because the hint is hidden there. A tablet can have a keyboard, so it keeps them."
      >
        <Stage>
          <SpecimenGrid minWidth="13rem">
            <Specimen label="keycap: stands on its own, in a hint line">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                Close the panel
                <Kbd>Esc</Kbd>
              </div>
            </Specimen>
            <Specimen label="soft: at the end of a row or button">
              <Button
                variant="ghost"
                aria-keyshortcuts="Meta+N"
                className="w-52 justify-between"
              >
                New chat
                <Kbd variant="soft">⌘N</Kbd>
              </Button>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Content"
        note="A Kbd is at least 20 px wide and grows with its text. It never wraps."
      >
        <Stage>
          <SpecimenGrid minWidth="7rem">
            <Specimen label="One key">
              <Kbd>K</Kbd>
            </Specimen>
            <Specimen label="Symbols">
              <Kbd>⌘⇧P</Kbd>
            </Specimen>
            <Specimen label="A word">
              <Kbd>Esc</Kbd>
            </Specimen>
            <Specimen label="Long">
              <Kbd>Ctrl+Shift+P</Kbd>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="For screen readers"
        note="Set aria-keyshortcuts on the control. Write modifiers as Meta, Control, Alt and Shift, joined by a plus. Pass aria-hidden={false} to a Kbd only when the keys are the content, such as in a list of shortcuts."
      >
        <Facts
          columns={["Hint", "aria-keyshortcuts"]}
          rows={[
            ["⌘K", "Meta+K"],
            ["⌘↵", "Meta+Enter"],
            ["⌃⇧P", "Control+Shift+P"],
            ["Esc", "Escape"],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
