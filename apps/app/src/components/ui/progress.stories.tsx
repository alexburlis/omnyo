import { Progress } from "@omnyo/shared-ui/progress";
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
import { ProgressExample } from "../../../.ladle/catalog/examples/progress";
import progressSource from "../../../.ladle/catalog/examples/progress.tsx?raw";

export default { title: "components/Progress" };

const AMOUNTS = [0, 35, 70, 100] as const;

export function Overview() {
  return (
    <CatalogPage id="progress">
      <Guide
        use={[
          "How far along a task is, when you can count its steps or bytes.",
          "That a task is working, when you cannot: pass value={null}.",
          "A thin bar inside another control, such as a file chip.",
        ]}
        avoid={[
          "Steps the person moves through: use Steps.",
          "The phases of a workflow: use Workflow progress.",
          "Waiting for content to appear: use Loading.",
        ]}
      />
      <Example
        source={progressSource}
        note="Pass a number from 0 to 100, or null when the amount is not known. Always write the amount next to the bar as text."
      >
        <ProgressExample />
      </Example>
      <Section
        title="Variants"
        note="A number fills the bar to that share and slides when it changes. A value outside 0 to 100 is held to the nearest end."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            {AMOUNTS.map((amount) => (
              <Specimen key={amount} label={`value={${amount}}`}>
                <Progress aria-label={`${amount} percent`} value={amount} />
              </Specimen>
            ))}
            <Specimen label="value={null}">
              <Progress aria-label="Working" value={null} />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <p className="max-w-2xl text-sm text-muted-foreground">
          With <code className="font-mono">null</code> a third of the bar sweeps
          across, again and again. With reduced motion on, it stops and holds
          half the bar.
        </p>
      </Section>
      <Section
        title="Heights"
        note="The default is 6 px. Pass a height class for a thinner bar beside text, such as h-1 for 4 px."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="Default, 6 px">
              <Progress aria-label="Default height" value={60} />
            </Specimen>
            <Specimen label="h-1, 4 px">
              <Progress aria-label="Thin" value={60} className="h-1" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section title="Names">
        <Facts
          columns={["Case", "What to do"]}
          rows={[
            [
              "Every bar",
              "Pass aria-label that names the task, such as “Import progress”. A screen reader reads it with the value.",
            ],
            [
              "Text beside it, such as Imported 2 of 5 chats",
              "Keep it. It says what the value means, which the bar cannot.",
            ],
            [
              "It is not a control",
              "It never takes focus, so it has no hover, focus or pressed state.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
