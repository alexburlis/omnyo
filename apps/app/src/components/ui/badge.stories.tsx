import { Badge } from "@omnyo/shared-ui/badge";
import { Pill, type PillVariant } from "@omnyo/shared-ui/pill";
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
import { BadgeExample } from "../../../.ladle/catalog/examples/badge";
import badgeSource from "../../../.ladle/catalog/examples/badge.tsx?raw";

export default {
  title: "components/Badge",
};

const PILL_VARIANTS: readonly {
  variant: PillVariant;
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
    label: "managed",
    use: "A filled tag inside a menu or a dense list",
  },
  {
    variant: "destructive",
    label: "Path not found",
    use: "Something is wrong with this item",
  },
  {
    variant: "emphasis",
    label: "active",
    use: "The one tag that must stand out, drawn in the inverse colors",
  },
];

const BADGE_VARIANTS = [
  {
    variant: "outline",
    label: "Shelved",
    use: "A quiet tag in a header",
  },
  {
    variant: "secondary",
    label: "omnyo/app",
    use: "A filled tag, such as a repository name",
  },
  {
    variant: "destructive",
    label: "Revoked",
    use: "Something is wrong with this item",
  },
  {
    variant: "default",
    label: "New",
    use: "The one tag that must stand out",
  },
] as const;

const LONG_LABEL = "feat/design-system-library-and-catalog";

export function Overview() {
  return (
    <CatalogPage id="badge">
      <Guide
        use={[
          "Pill: a short tag next to a name, such as fork, child, Official or a branch.",
          "Badge: the same tag, when it needs a title, a role or another attribute of a div.",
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
        title="Pill or badge"
        note="Both draw the same rounded tag, and the app uses both: the Official label is a pill in the plugin list and a badge in the marketplace list. Choose Pill. Choose Badge only when the tag needs attributes that Pill does not take."
      >
        <Facts
          columns={["", "Pill", "Badge"]}
          rows={[
            ["Element", "span, so it can sit inside a sentence", "div"],
            [
              "Accepts",
              "className and children only",
              "Any attribute of a div, such as title or role",
            ],
            [
              "A long label",
              "Cut with an ellipsis when its width is limited",
              "Wraps onto more lines",
            ],
            ["Sizes", "default and sm", "One"],
            [
              "Variants",
              "outline, secondary, destructive, emphasis",
              "outline, secondary, destructive, default",
            ],
            [
              "Used for",
              "Child and fork tags, Official, a crashed plugin, git push details, a path that is not found",
              "Shelved, Official, a GitHub mode, repository names",
            ],
          ]}
        />
      </Section>
      <Section
        title="Variants"
        note="Pill, then Badge. Each has one quiet outline and one inverse that stands out."
      >
        <Stage className="flex flex-col gap-3">
          {PILL_VARIANTS.map(({ variant, label, use }) => (
            <div key={variant} className="flex items-center gap-4">
              <div className="w-32 shrink-0">
                <Pill variant={variant}>{label}</Pill>
              </div>
              <span className="min-w-0 text-xs text-muted-foreground">
                {variant}: {use}
              </span>
            </div>
          ))}
        </Stage>
        <Stage className="flex flex-col gap-3">
          {BADGE_VARIANTS.map(({ variant, label, use }) => (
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
        title="Pill sizes"
        note="Use sm beside small text, such as in a header or a menu row. Badge has one size."
      >
        <Stage>
          <SpecimenGrid minWidth="8rem">
            <Specimen label="default, px-2">
              <Pill variant="outline">fork</Pill>
            </Specimen>
            <Specimen label="sm, px-1.5">
              <Pill variant="outline" size="sm">
                fork
              </Pill>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="Both are given the same width, max-w-40. The pill is cut, and the badge wraps."
      >
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label="Pill">
              <Pill variant="outline" className="max-w-40">
                {LONG_LABEL}
              </Pill>
            </Specimen>
            <Specimen label="Badge">
              <Badge variant="outline" className="max-w-40">
                {LONG_LABEL}
              </Badge>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
    </CatalogPage>
  );
}
