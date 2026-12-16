import { useState } from "react";
import { Slider } from "@omnyo/shared-ui/slider";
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
import { SliderExample } from "../../../.ladle/catalog/examples/slider";
import sliderSource from "../../../.ladle/catalog/examples/slider.tsx?raw";

export default { title: "components/Slider" };

function Range({
  label,
  initial,
  disabled,
}: {
  label: string;
  initial: number;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(initial);

  return (
    <Slider
      aria-label={label}
      disabled={disabled}
      value={[value]}
      onValueChange={([next]) => setValue(next ?? value)}
    />
  );
}

export function Overview() {
  return (
    <CatalogPage id="slider">
      <Guide
        use={[
          "A number in a range where close enough is fine, such as a width or a volume.",
          "A setting where seeing the result while dragging helps.",
        ]}
        avoid={[
          "An exact number: use Text field.",
          "A few named choices: use Segmented control or Radio group.",
          "A task that is partway done: use Progress.",
        ]}
      />
      <Example
        source={sliderSource}
        note="Show the name and the current value beside it. Point aria-labelledby at the name, and use aria-valuetext when the number needs a unit. It has one thumb."
      >
        <SliderExample />
      </Example>
      <Section
        title="States"
        note="The range runs from 0 to 100 here. A slider has no hover style."
      >
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label="Rest">
              <Range label="Rest" initial={40} />
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus" target='[role="slider"]'>
                <Range label="Focus" initial={40} />
              </Force>
            </Specimen>
            <Specimen label="At the minimum">
              <Range label="At the minimum" initial={0} />
            </Specimen>
            <Specimen label="At the maximum">
              <Range label="At the maximum" initial={100} />
            </Specimen>
            <Specimen label="Disabled">
              <Range label="Disabled" initial={40} disabled />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The thumb grows on touch screens, and so does the area around it that can be dragged."
      >
        <Stage>
          <Range label="Sizes" initial={40} />
        </Stage>
        <Facts
          columns={["Input", "Thumb", "Hit area"]}
          rows={[
            ["Mouse", "16 px", "24 px"],
            ["Touch", "24 px", "44 px"],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the thumb."],
            ["Right or Up", "Raises the value by one step."],
            ["Left or Down", "Lowers the value by one step."],
            [
              "Page Up, Page Down",
              "Raises or lowers the value by ten steps. Shift with an arrow key does the same.",
            ],
            ["Home, End", "Go to the minimum or the maximum."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
