import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { CheckMark, SuccessCheck } from "@omnyo/shared-ui/success-check";
import {
  CatalogPage,
  Example,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { SuccessCheckExample } from "../../../.ladle/catalog/examples/success-check";
import successCheckSource from "../../../.ladle/catalog/examples/success-check.tsx?raw";

export default { title: "components/Success check" };

export function Overview() {
  return (
    <CatalogPage id="success-check">
      <Guide
        use={[
          "Confirming that a save, setup or import the person started has finished.",
          "Next to the words that say what finished, such as Saved.",
        ]}
        avoid={[
          "A selected option in a menu or list: use the Check icon. See Icon.",
          "A result that needs a message of its own: use Notice, or a toast with appToast.",
          "A task that is still running: use Progress or a spinner.",
        ]}
      />
      <Example
        source={successCheckSource}
        note="Show it only once the work is done. Give it a new key to draw it again after the next save."
      >
        <SuccessCheckExample />
      </Example>
      <Section title="Variants" note="Pick the size by the text beside it.">
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="sm, 16 px: beside a line of status text">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <SuccessCheck size="sm" />
                Saved
              </p>
            </Specimen>
            <Specimen label="md, 20 px: the default">
              <SuccessCheck />
            </Specimen>
            <Specimen label="lg, 32 px: beside a title in a card">
              <div className="flex items-center gap-3">
                <SuccessCheck size="lg" />
                <p className="text-sm font-medium">Setup confirmed</p>
              </div>
            </Specimen>
            <Specimen label="CheckMark: only the tick, in the text color">
              <p className="flex items-center gap-1.5 text-xs text-success-foreground">
                <CheckMark />
                Connected
              </p>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="States"
        note="Without animate the check is simply there. With animate the badge scales in and the tick draws once when it mounts. With reduced motion on, both are drawn at once."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="Still">
              <SuccessCheck size="lg" />
            </Specimen>
            <Specimen label="Animated">
              <Replay />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Names"
        note="With no label the check is hidden from screen readers, because the text beside it says what happened. Pass label when nothing else does, and it becomes an image with that name."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="No label, with text">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <SuccessCheck size="sm" />
                Workflow saved
              </p>
            </Specimen>
            <Specimen label='label="Import finished"'>
              <SuccessCheck label="Import finished" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
    </CatalogPage>
  );
}

function Replay() {
  const [plays, setPlays] = useState(1);

  return (
    <div className="flex items-center gap-3">
      <SuccessCheck key={plays} animate size="lg" />
      <Button
        variant="outline"
        size="sm"
        onClick={() => setPlays((count) => count + 1)}
      >
        Play again
      </Button>
    </div>
  );
}
