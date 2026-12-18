import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@omnyo/shared-ui/card";
import { Button } from "@omnyo/shared-ui/button";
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
import { CardExample } from "../../../.ladle/catalog/examples/card";
import cardSource from "../../../.ladle/catalog/examples/card.tsx?raw";

export default {
  title: "components/Card",
};

function TemplateCard() {
  return (
    <Card asChild variant="interactive">
      <button type="button" className="w-full text-left">
        <CardHeader>
          <span className="mb-1 grid size-8 place-items-center rounded-lg bg-state-hover text-muted-foreground">
            <Icon name="GitPullRequest" className="size-4" aria-hidden="true" />
          </span>
          <CardTitle className="text-sm">Release review</CardTitle>
          <CardDescription className="text-xs">
            Independent checks before anything ships to your users.
          </CardDescription>
        </CardHeader>
      </button>
    </Card>
  );
}

export function Overview() {
  return (
    <CatalogPage id="card">
      <Guide
        use={[
          "A group of related content that stands on its own, such as a setting with its controls.",
          "A whole tile that opens something, such as a template or a plugin. Use the interactive variant with asChild.",
          "A quiet well inside a page: recessed.",
        ]}
        avoid={[
          "A row in a list: use Status row or Resource list.",
          "A tile that holds its own buttons and also opens: use the browse card on Resource list. A button inside an interactive card is a button inside a button.",
          "A message about a problem: use Notice.",
        ]}
      />
      <Example source={cardSource}>
        <CardExample />
      </Example>
      <Section
        title="Variants"
        note="Pick by how much the card should stand out and whether it can be pressed."
      >
        <Stage>
          <div className="grid gap-3 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>default</CardTitle>
                <CardDescription>
                  A hairline border and a soft shadow. A group that stands on
                  the page.
                </CardDescription>
              </CardHeader>
            </Card>
            <Card variant="recessed">
              <CardHeader>
                <CardTitle>recessed</CardTitle>
                <CardDescription>
                  A sunken well with no border. Secondary content inside a page.
                </CardDescription>
              </CardHeader>
            </Card>
            <Card variant="flat">
              <CardHeader>
                <CardTitle>flat</CardTitle>
                <CardDescription>
                  A border and no shadow. Dense stacks, or a card inside a card.
                </CardDescription>
              </CardHeader>
            </Card>
            <Card asChild variant="interactive">
              <button type="button" className="text-left">
                <CardHeader>
                  <CardTitle>interactive</CardTitle>
                  <CardDescription>
                    Lifts on hover. The whole card is the button or link.
                  </CardDescription>
                </CardHeader>
              </button>
            </Card>
          </div>
        </Stage>
      </Section>
      <Section
        title="Parts"
        note="Header, content and footer each have their own padding, so use any of them without the others."
      >
        <Stage>
          <Card>
            <CardHeader>
              <CardTitle>Dev server</CardTitle>
              <CardDescription>
                Starts when a chat needs a page to look at.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">
              Runs on Mac Pro, on port 61424.
            </CardContent>
            <CardFooter>
              <Button>Open</Button>
              <Button variant="ghost">Stop</Button>
            </CardFooter>
          </Card>
        </Stage>
        <Facts
          columns={["Part", "What it is"]}
          rows={[
            [
              "Card",
              "The surface. Rounded, with the variant’s border and fill.",
            ],
            [
              "CardHeader",
              "20 px of padding. Stacks the title and description.",
            ],
            [
              "CardTitle",
              "A semibold line of text. It is a div, not a heading.",
            ],
            ["CardDescription", "Small muted text."],
            ["CardContent", "20 px of padding on the sides and bottom."],
            ["CardFooter", "A row of buttons, with 8 px between them."],
          ]}
        />
      </Section>
      <Section
        title="Interactive states"
        note="Only the interactive variant reacts. It is drawn on its own child, so give it a button or a link with asChild, never a div with a tabIndex."
      >
        <Stage>
          <SpecimenGrid minWidth="13rem">
            <Specimen label="Rest">
              <TemplateCard />
            </Specimen>
            <Specimen label="Hover">
              <Force state="hover">
                <TemplateCard />
              </Force>
            </Specimen>
            <Specimen label="Pressed">
              <Force state={["hover", "active"]}>
                <TemplateCard />
              </Force>
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus">
                <TemplateCard />
              </Force>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="As a link"
        note="A link needs no state or handler. The browser follows it. A link is inline until you say otherwise, so add block, or its border and padding are not drawn as a box."
      >
        <Stage>
          <Card asChild variant="interactive" className="block max-w-sm">
            <a href="#card-as-a-link">
              <CardHeader>
                <CardTitle className="text-sm">Competitor scan</CardTitle>
                <CardDescription className="text-xs">
                  A weekly summary of what changed on the sites you track.
                </CardDescription>
              </CardHeader>
            </a>
          </Card>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="A title and a description wrap. When cards in a grid must keep the same height, add truncate to the title and line-clamp-2 to the description."
      >
        <Stage>
          <SpecimenGrid minWidth="13rem">
            <Specimen label="Wraps">
              <Card className="w-full max-w-64">
                <CardHeader>
                  <CardTitle>feat/design-system-library-and-catalog</CardTitle>
                  <CardDescription>
                    Runs the checks, reviews the diff and posts a summary to the
                    release chat before anything ships.
                  </CardDescription>
                </CardHeader>
              </Card>
            </Specimen>
            <Specimen label="truncate and line-clamp-2">
              <Card className="w-full max-w-64">
                <CardHeader>
                  <CardTitle className="truncate">
                    feat/design-system-library-and-catalog
                  </CardTitle>
                  <CardDescription className="line-clamp-2">
                    Runs the checks, reviews the diff and posts a summary to the
                    release chat before anything ships.
                  </CardDescription>
                </CardHeader>
              </Card>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves to an interactive card made with asChild, and shows the focus ring. A plain card is not a stop.",
            ],
            ["Return or Space", "Presses a card that is a button."],
            ["Return", "Follows a card that is a link."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
