import { Badge, type BadgeVariant } from "@omnyo/shared-ui/badge";
import {
  CatalogPage,
  Example,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { BadgeExample } from "../../../.ladle/catalog/examples/badge";
import badgeSource from "../../../.ladle/catalog/examples/badge.tsx?raw";

export default {
  title: "components/Badge",
};

const VARIANTS: readonly {
  variant: BadgeVariant;
  label: string;
  use: string;
}[] = [
  {
    variant: "outline",
    label: "child",
    use: "The usual tag, next to a name: child, fork, Official, a branch",
  },
  {
    variant: "secondary",
    label: "omnyo/app",
    use: "A filled tag inside a menu or a dense list, such as a repository",
  },
  {
    variant: "destructive",
    label: "Path not found",
    use: "Something is wrong with this item",
  },
  {
    variant: "default",
    label: "New",
    use: "The one tag that must stand out, drawn in the inverse colors",
  },
];

const LONG_LABEL = "feat/design-system-library-and-catalog";

export function Overview() {
  return (
    <CatalogPage id="badge">
      <Guide
        use={[
          "A short tag next to a name, such as fork, child, Official or a branch.",
          "A value that never changes while you look at it, such as a repository.",
        ]}
        avoid={[
          "A state such as Running or Didn’t start: use Status row.",
          "An icon with a count and an explanation: use Status row, Meta chip.",
          "Anything you can press: use Button.",
        ]}
      />
      <Example source={badgeSource}>
        <BadgeExample />
      </Example>
      <Section
        title="Variants"
        note="Use outline unless you have a reason not to. Use default at most once on a screen."
      >
        <Stage className="flex flex-col gap-3">
          {VARIANTS.map(({ variant, label, use }) => (
            <div key={variant} className="flex items-center gap-4">
              <div className="w-32 shrink-0">
                <Badge variant={variant}>{label}</Badge>
              </div>
              <span className="min-w-0 text-xs text-muted-foreground">
                {variant}: {use}
              </span>
            </div>
          ))}
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Use sm beside small text, such as in a header or a menu row."
      >
        <Stage>
          <SpecimenGrid minWidth="8rem">
            <Specimen label="default, px-2">
              <Badge variant="outline">fork</Badge>
            </Specimen>
            <Specimen label="sm, px-1.5">
              <Badge variant="outline" size="sm">
                fork
              </Badge>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="A badge is never wider than its container, and a label that does not fit ends in an ellipsis. Set a width such as max-w-40 to cut it earlier, and pass title so the whole label can still be read."
      >
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label="No width">
              <Badge variant="outline">{LONG_LABEL}</Badge>
            </Specimen>
            <Specimen label="max-w-40">
              <Badge variant="outline" className="max-w-40" title={LONG_LABEL}>
                {LONG_LABEL}
              </Badge>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
    </CatalogPage>
  );
}
