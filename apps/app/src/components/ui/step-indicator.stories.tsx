import { StepIndicator } from "@omnyo/shared-ui/step-indicator";
import {
  CatalogPage,
  Example,
  Guide,
  Section,
  Specimen,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { StepIndicatorExample } from "../../../.ladle/catalog/examples/step-indicator";
import stepIndicatorSource from "../../../.ladle/catalog/examples/step-indicator.tsx?raw";

export default {
  title: "components/Step indicator",
};

const STEPS = [
  { id: "import", label: "Import" },
  { id: "brief", label: "Brief" },
  { id: "preview", label: "Preview" },
  { id: "run", label: "Run" },
] as const;

export function Overview() {
  return (
    <CatalogPage id="step-indicator">
      <Guide
        use={[
          "A short flow that someone moves through in order, such as setting up a workflow.",
          "Showing where they are and what is done, above the content of the current step.",
        ]}
        avoid={[
          "Switching between sections in any order: use Tabs.",
          "Progress of one running task: use Progress.",
          "Progress of a running workflow: use Workflow progress.",
        ]}
      />
      <Example
        source={stepIndicatorSource}
        note="StepIndicator only shows the position. It takes no clicks and no focus, so move with your own Back and Continue buttons. StepTransition slides the content of the old step out and the new one in, in the direction you pass."
      >
        <StepIndicatorExample />
      </Example>
      <Section
        title="States"
        note="A step is complete, current or not started. The line between two steps fills once the step before it is complete."
      >
        <Stage className="flex flex-col gap-6">
          {STEPS.map((step, index) => (
            <Specimen key={step.id} label={`Step ${index + 1} is current`}>
              <StepIndicator
                steps={STEPS}
                currentIndex={index}
                className="max-w-lg"
              />
            </Specimen>
          ))}
          <Specimen label="Every step complete">
            <StepIndicator
              steps={STEPS}
              currentIndex={STEPS.length}
              className="max-w-lg"
            />
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Narrow width"
        note="Below 30 rem (480 px) of width, only the current label stays visible. The other steps keep their number and a screen-reader label."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="Narrow, 288 px">
            <div className="w-72 max-w-full">
              <StepIndicator steps={STEPS} currentIndex={1} />
            </div>
          </Specimen>
          <Specimen label="Long name, 288 px">
            <div className="w-72 max-w-full">
              <StepIndicator
                steps={[
                  { id: "import", label: "Import" },
                  { id: "brief", label: "Describe the product and audience" },
                  { id: "run", label: "Run" },
                ]}
                currentIndex={1}
              />
            </div>
          </Specimen>
        </Stage>
      </Section>
    </CatalogPage>
  );
}
