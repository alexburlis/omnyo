import { useState } from "react";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@omnyo/shared-ui/segmented-control";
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
import { SegmentedControlExample } from "../../../.ladle/catalog/examples/segmented-control";
import segmentedControlSource from "../../../.ladle/catalog/examples/segmented-control.tsx?raw";

export default {
  title: "components/Segmented control",
};

function Demo({
  ariaLabel,
  options,
  initial,
  size,
  fullWidth,
}: {
  ariaLabel: string;
  options: readonly SegmentedControlOption<string>[];
  initial: string;
  size?: "default" | "sm";
  fullWidth?: boolean;
}) {
  const [value, setValue] = useState(initial);

  return (
    <SegmentedControl
      ariaLabel={ariaLabel}
      options={options}
      value={value}
      onValueChange={setValue}
      size={size}
      fullWidth={fullWidth}
    />
  );
}

const RANGE_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
] as const;

const LAYOUT_OPTIONS = [
  { value: "stacked", label: "Stacked", icon: "Rows2" },
  { value: "split", label: "Split", icon: "Columns2" },
] as const;

const LAYOUT_ICON_OPTIONS = [
  {
    value: "stacked",
    label: null,
    icon: "Rows2",
    ariaLabel: "Stacked diff view",
    title: "Stacked diff view",
  },
  {
    value: "split",
    label: null,
    icon: "Columns2",
    ariaLabel: "Split diff view",
    title: "Split diff view",
  },
] as const;

const DISABLED_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "year", label: "Year", disabled: true },
] as const;

const LONG_OPTIONS = [
  { value: "waiting", label: "Waiting on you" },
  { value: "done", label: "Done" },
] as const;

export function Overview() {
  return (
    <CatalogPage id="segmented-control">
      <Guide
        use={[
          "Switching between two to five views or modes of the same content.",
          "A choice that must always have one answer, such as Day, Week or Month.",
        ]}
        avoid={[
          "Moving between sections of a page: use Tabs.",
          "A choice made in a form and saved later: use Radio group.",
          "Options that can each be on or off: use Toggle group.",
          "More than five options, or long labels: use Select.",
        ]}
      />
      <Example source={segmentedControlSource}>
        <SegmentedControlExample />
      </Example>
      <Section
        title="Variants"
        note="Keep each segment to a word or two, or an icon. The control is as wide as its widest segment times the number of segments, unless it fills its container."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            <Specimen label="Text: views of one thing">
              <Demo
                ariaLabel="Usage range"
                options={RANGE_OPTIONS}
                initial="week"
              />
            </Specimen>
            <Specimen label="Icon and text: a dense toolbar">
              <Demo
                ariaLabel="Diff layout"
                size="sm"
                options={LAYOUT_OPTIONS}
                initial="stacked"
              />
            </Specimen>
            <Specimen label="Icon only: add ariaLabel">
              <Demo
                ariaLabel="Diff view mode"
                size="sm"
                options={LAYOUT_ICON_OPTIONS}
                initial="split"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <Stage>
          <Specimen label="fullWidth: fills a narrow panel">
            <div className="w-full max-w-xs">
              <Demo
                ariaLabel="Panel range"
                size="sm"
                fullWidth
                options={[
                  { value: "day", label: "Today" },
                  { value: "week", label: "This week" },
                  { value: "month", label: "This month" },
                ]}
                initial="day"
              />
            </div>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="States"
        note="Exactly one segment is selected. Hover brightens the text of a segment that is not selected. Press a segment to see the highlight slide to it. Tab to a control to see the focus ring inside the selected segment."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            <Specimen label="First selected">
              <Demo
                ariaLabel="Range, first selected"
                options={RANGE_OPTIONS}
                initial="day"
              />
            </Specimen>
            <Specimen label="Last selected">
              <Demo
                ariaLabel="Range, last selected"
                options={RANGE_OPTIONS}
                initial="month"
              />
            </Specimen>
            <Specimen label="Hover on Month">
              <Force state="hover" target='[role="radio"]:nth-of-type(3)'>
                <Demo
                  ariaLabel="Range, hover"
                  options={RANGE_OPTIONS}
                  initial="day"
                />
              </Force>
            </Specimen>
            <Specimen label="One segment disabled">
              <Demo
                ariaLabel="Range, one disabled"
                options={DISABLED_OPTIONS}
                initial="day"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch heights."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            <Specimen label="default">
              <Demo
                ariaLabel="Range, default size"
                options={RANGE_OPTIONS}
                initial="week"
              />
            </Specimen>
            <Specimen label="sm">
              <Demo
                ariaLabel="Range, small size"
                size="sm"
                options={RANGE_OPTIONS}
                initial="week"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <Facts
          columns={["Size", "Mouse", "Touch", "Where"]}
          rows={[
            ["default", "28 px", "32 px", "Settings and page headers"],
            ["sm", "24 px", "28 px", "Toolbars and side panels"],
          ]}
        />
      </Section>
      <Section
        title="Long labels"
        note="A label never wraps and every segment gets the same width, so one long label widens them all: Done is as wide as Waiting on you. In a space that is too narrow the text runs into its neighbour. Shorten the labels, or use Select."
      >
        <Stage>
          <Demo
            ariaLabel="Chat status"
            size="sm"
            options={LONG_OPTIONS}
            initial="waiting"
          />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves to the selected segment only. The focus ring shows only for keys.",
            ],
            [
              "Right or Down",
              "Selects the next segment, and wraps from the last to the first. Disabled segments are skipped.",
            ],
            [
              "Left or Up",
              "Selects the previous segment, and wraps from the first to the last.",
            ],
            ["Home and End", "Select the first or last segment."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
