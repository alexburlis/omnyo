import { Button } from "@omnyo/shared-ui/button";
import {
  CopyActionButton,
  useCopyFeedback,
} from "@omnyo/shared-ui/copy-button";
import { CopyGlyph } from "@/components/ui/copy-button";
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
import { CopyButtonExample } from "../../../.ladle/catalog/examples/copy-button";
import copyButtonSource from "../../../.ladle/catalog/examples/copy-button.tsx?raw";

export default { title: "components/Copy button" };

type CopyVariant = "ghost" | "soft" | "outline";

const BRANCH = "feat/design-system-library";

/** Reports success without touching the clipboard, so the catalog stays inert. */
const pretendToCopy = () => true;

function CopyDemo({
  variant,
  size,
}: {
  variant?: CopyVariant;
  size?: "lg" | "default" | "sm" | "xs";
}) {
  return (
    <CopyActionButton
      text={BRANCH}
      label="Copy branch name"
      variant={variant}
      size={size}
      onCopyText={pretendToCopy}
    />
  );
}

function OwnTrigger() {
  const { copied, copy } = useCopyFeedback(pretendToCopy);

  return (
    <div className="flex min-w-0 items-center gap-1">
      <code className="min-w-0 truncate font-mono text-xs">{BRANCH}</code>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Copy branch name"
        className="text-muted-foreground"
        onClick={() => void copy(BRANCH)}
      >
        <CopyGlyph copied={copied} />
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="copy-button">
      <Guide
        use={[
          "Copying a link, command or ID that is shown beside the button.",
          "Confirming the copy in the button itself, with no toast.",
        ]}
        avoid={[
          "A copy icon on its own in the app: use the app's CopyButton. Plugins cannot import it, so build one with useCopyFeedback.",
          "Any other action: use Button.",
        ]}
      />
      <Example
        source={copyButtonSource}
        note="onCopyText writes the text and says whether it worked. The button shows Copied for 1.5 seconds after it returns true."
      >
        <CopyButtonExample />
      </Example>
      <Section
        title="Variants"
        note="Pass any Button variant. ghost, the default, sits beside a value. soft sits at the end of a row. outline floats over a code block. The text is muted, so add text-foreground in a row, as the invite links do."
      >
        <Stage>
          <SpecimenGrid minWidth="5rem">
            <Specimen label="ghost">
              <CopyDemo />
            </Specimen>
            <Specimen label="soft">
              <CopyDemo variant="soft" />
            </Specimen>
            <Specimen label="outline">
              <CopyDemo variant="outline" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="States"
        note="After a copy the text reads Copied for 1.5 seconds, then goes back to Copy. Press any button on this page to see it. The catalog does not touch your clipboard."
      >
        <Stage>
          <SpecimenGrid minWidth="5rem">
            <Specimen label="Rest">
              <CopyDemo variant="soft" />
            </Specimen>
            <Specimen label="Hover">
              <Force state="hover">
                <CopyDemo variant="soft" />
              </Force>
            </Specimen>
            <Specimen label="Pressed">
              <Force state={["hover", "active"]}>
                <CopyDemo variant="soft" />
              </Force>
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus">
                <CopyDemo variant="soft" />
              </Force>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The default is sm. Choose Tablet or Phone above to see the touch sizes."
      >
        <Stage>
          <SpecimenGrid minWidth="4.5rem">
            {(["lg", "default", "sm", "xs"] as const).map((size) => (
              <Specimen key={size} label={size}>
                <CopyDemo variant="soft" size={size} />
              </Specimen>
            ))}
          </SpecimenGrid>
        </Stage>
        <Facts
          columns={["Size", "Mouse", "Touch"]}
          rows={[
            ["lg", "36 px", "40 px"],
            ["default", "28 px", "36 px"],
            ["sm", "24 px", "32 px"],
            ["xs", "20 px", "36 px"],
          ]}
        />
      </Section>
      <Section
        title="Your own trigger"
        note="useCopyFeedback returns copied and copy. copied turns true after copy succeeds and back to false after 1.5 seconds. In the app, CopyGlyph swaps a copy icon for a check. It is hidden from screen readers, so name the button and announce the result yourself."
      >
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label="copied false">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Copy branch name"
                className="text-muted-foreground"
              >
                <CopyGlyph copied={false} />
              </Button>
            </Specimen>
            <Specimen label="copied true">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Copy branch name"
                className="text-muted-foreground"
              >
                <CopyGlyph copied />
              </Button>
            </Specimen>
            <Specimen label="With the hook: press the icon">
              <OwnTrigger />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section title="Props">
        <Facts
          columns={["Prop", "What it does"]}
          rows={[
            ["text", "The text to copy."],
            [
              "label",
              "The accessible name of the button. It does not change when the text becomes Copied.",
            ],
            [
              "onCopyText",
              "Receives the text. Return true, or a promise of true, when it was copied. On false the button stays as it was and shows nothing.",
            ],
            [
              "idleLabel, copiedLabel",
              "The visible text. They default to Copy and Copied.",
            ],
            [
              "variant, size",
              "Any Button variant and size. They default to ghost and sm.",
            ],
          ]}
        />
        <p className="max-w-2xl text-sm text-muted-foreground">
          In the app, pass copyToClipboard from @/lib/clipboard. In a plugin,
          pass experimental_copyToClipboard from the plugin SDK. Both write
          through the desktop shell when there is one. The example uses the
          browser’s own clipboard so that it runs anywhere.
        </p>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the button. The focus ring shows only for keys."],
            ["Return or Space", "Copies the text."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
