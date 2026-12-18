import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { Switch } from "@omnyo/shared-ui/switch";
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
import { SwitchExample } from "../../../.ladle/catalog/examples/switch";
import switchSource from "../../../.ladle/catalog/examples/switch.tsx?raw";

export default { title: "components/Switch" };

/** The Label follows the Switch as its sibling, so a disabled switch dims it. */
function SwitchRow({
  label,
  initial = false,
  size,
  disabled,
  isFocused = false,
}: {
  label: string;
  initial?: boolean;
  size?: "default" | "sm";
  disabled?: boolean;
  isFocused?: boolean;
}) {
  const id = useId();
  const [checked, setChecked] = useState(initial);

  const control = (
    <Switch
      id={id}
      checked={checked}
      onCheckedChange={setChecked}
      size={size}
      disabled={disabled}
    />
  );

  return (
    <div className="flex items-center gap-2">
      {isFocused ? <Force state="focus">{control}</Force> : control}
      <Label htmlFor={id}>{label}</Label>
    </div>
  );
}

/** A label that wraps beside a switch at the end of the row. */
function SpreadRow({ label }: { label: string }) {
  const id = useId();
  const [checked, setChecked] = useState(true);

  return (
    <div className="flex w-full max-w-64 items-start justify-between gap-4">
      <Label htmlFor={id} className="min-w-0 leading-4">
        {label}
      </Label>
      <Switch id={id} checked={checked} onCheckedChange={setChecked} />
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="switch">
      <Guide
        use={[
          "One setting that is on or off and takes effect the moment it is flipped.",
          "A setting in a list of settings, with its explanation beside it.",
        ]}
        avoid={[
          "Options that wait for Save: use Checkbox.",
          "One choice out of several: use Radio group.",
          "An action, such as Restart: use Button.",
        ]}
      />
      <Example
        source={switchSource}
        note="Name it with a Label and htmlFor. Use aria-label only when no visible text names it. The switch is a button with role switch, so a screen reader says on or off."
      >
        <SwitchExample />
      </Example>
      <Section
        title="States"
        note="A switch has no hover or pressed style. Clicking its label flips it."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="Off">
              <SwitchRow label="Dim splits" />
            </Specimen>
            <Specimen label="On">
              <SwitchRow label="Dim splits" initial />
            </Specimen>
            <Specimen label="Focus">
              <SwitchRow label="Dim splits" isFocused />
            </Specimen>
            <Specimen label="Focus, on">
              <SwitchRow label="Dim splits" initial isFocused />
            </Specimen>
            <Specimen label="Disabled">
              <SwitchRow label="Dim splits" disabled />
            </Specimen>
            <Specimen label="Disabled, on">
              <SwitchRow label="Dim splits" initial disabled />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Small is the default and fits a row of settings. The larger switch suits one that stands alone. The hit area grows on touch screens, so a tap near the switch still counts."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="Small, the default">
              <SwitchRow label="Keep awake" size="sm" initial />
            </Specimen>
            <Specimen label="Default size">
              <SwitchRow label="Keep awake" size="default" initial />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <Facts
          columns={["Size", "Switch", "Mouse hit area", "Touch hit area"]}
          rows={[
            ["sm", "28 by 16 px", "28 by 16 px", "36 by 36 px"],
            ["default", "38 by 22 px", "38 by 22 px", "46 by 42 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="Let the label wrap and keep the switch at the end of the row. The switch never shrinks."
      >
        <Stage>
          <SpreadRow label="Fade out every split in this window that does not have focus" />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the switch."],
            ["Space or Return", "Flips the switch."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
