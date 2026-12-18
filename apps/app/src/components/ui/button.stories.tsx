import { Button, type ButtonProps } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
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
import { ButtonExample } from "../../../.ladle/catalog/examples/button";
import buttonSource from "../../../.ladle/catalog/examples/button.tsx?raw";

export default { title: "components/Button" };

type ButtonVariant = NonNullable<ButtonProps["variant"]>;

const VARIANTS: readonly {
  variant: ButtonVariant;
  label: string;
  use: string;
}[] = [
  {
    variant: "default",
    label: "Save changes",
    use: "The one main action on a surface",
  },
  {
    variant: "outline",
    label: "Connect repo",
    use: "Another action of equal standing",
  },
  {
    variant: "secondary",
    label: "Export",
    use: "A filled action that is not the main one",
  },
  { variant: "soft", label: "Restart", use: "An action inside a list row" },
  { variant: "ghost", label: "Cancel", use: "Cancel, and toolbar icons" },
  {
    variant: "destructive",
    label: "Delete project",
    use: "Confirming something that cannot be undone",
  },
  { variant: "link", label: "View docs", use: "An action in a sentence" },
];

export function Overview() {
  return (
    <CatalogPage id="button">
      <Guide
        use={[
          "An action that happens here, such as Save or Retry.",
          "Opening a dialog, menu or popover.",
          "A toggle, with aria-pressed and the ghost variant.",
        ]}
        avoid={[
          "Going to another page: use a link.",
          "Switching between views: use Segmented control.",
          "A setting that is on or off: use Switch.",
        ]}
      />
      <Example source={buttonSource}>
        <ButtonExample />
      </Example>
      <Section
        title="Variants"
        note="One default button per surface. It is the only filled, high-contrast control there."
      >
        <Stage className="flex flex-col gap-3">
          {VARIANTS.map(({ variant, label, use }) => (
            <div key={variant} className="flex items-center gap-4">
              <div className="w-32 shrink-0">
                <Button variant={variant}>{label}</Button>
              </div>
              <span className="min-w-0 text-xs text-muted-foreground">
                {variant}: {use}
              </span>
            </div>
          ))}
        </Stage>
      </Section>
      <Section title="States">
        <Stage className="flex flex-col gap-5">
          {(["default", "outline", "soft", "ghost"] as const).map((variant) => (
            <SpecimenGrid key={variant} minWidth="4.5rem">
              <Specimen label={variant}>
                <Button variant={variant}>Retry</Button>
              </Specimen>
              <Specimen label="Hover">
                <Force state="hover">
                  <Button variant={variant}>Retry</Button>
                </Force>
              </Specimen>
              <Specimen label="Pressed">
                <Force state={["hover", "active"]}>
                  <Button variant={variant}>Retry</Button>
                </Force>
              </Specimen>
              <Specimen label="Focus">
                <Force state="focus">
                  <Button variant={variant}>Retry</Button>
                </Force>
              </Specimen>
              <Specimen label="Disabled">
                <Button variant={variant} disabled>
                  Retry
                </Button>
              </Specimen>
            </SpecimenGrid>
          ))}
          <SpecimenGrid minWidth="4.5rem">
            <Specimen label="Toggled on">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Pin"
                aria-pressed="true"
              >
                <Icon name="Pin" aria-hidden="true" />
              </Button>
            </Specimen>
            <Specimen label="Busy">
              <Button variant="outline" disabled aria-busy="true">
                <Icon
                  name="Spinner"
                  aria-hidden="true"
                  className="animate-spin"
                />
                Saving
              </Button>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Choose a size by where the button sits. Choose Tablet or Phone above to see the touch sizes."
      >
        <Stage className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button size="lg">Large</Button>
            <Button>Default</Button>
            <Button size="sm">Small</Button>
            <Button size="xs">Extra small</Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {(["icon", "icon-sm", "icon-xs"] as const).map((size) => (
              <Button
                key={size}
                size={size}
                variant="outline"
                aria-label={`Add, ${size}`}
              >
                <Icon name="Plus" aria-hidden="true" />
              </Button>
            ))}
          </div>
        </Stage>
        <Facts
          columns={["Size", "Mouse", "Touch", "Where"]}
          rows={[
            ["lg", "36 px", "40 px", "Onboarding and empty pages"],
            ["default, icon", "28 px", "36 px", "Dialogs, forms and toolbars"],
            ["sm, icon-sm", "24 px", "32 px", "Headers and dense panels"],
            ["xs, icon-xs", "20 px", "36 px", "Inside a list row"],
          ]}
        />
      </Section>
      <Section
        title="Long labels"
        note="A label never wraps. Give the button min-w-0 and truncate the text inside it."
      >
        <Stage>
          <div className="flex max-w-64 gap-2">
            <Button variant="outline" className="min-w-0 flex-1">
              <Icon name="GitBranch" aria-hidden="true" />
              <span className="truncate">
                feat/design-system-library-and-catalog
              </span>
            </Button>
            <Button>Open</Button>
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the button. The focus ring shows only for keys."],
            ["Return or Space", "Presses it."],
            ["Esc", "Nothing. The dialog or popover around the button closes."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
