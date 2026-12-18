import { Icon } from "@omnyo/shared-ui/icon";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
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
import { LoadingExample } from "../../../.ladle/catalog/examples/skeleton";
import loadingSource from "../../../.ladle/catalog/examples/skeleton.tsx?raw";

export default { title: "components/Skeleton" };

export function Overview() {
  return (
    <CatalogPage id="skeleton">
      <Guide
        use={[
          "Holding the place of a list, card or page while its data loads.",
          "Content whose shape you know before it arrives.",
          "Anything that can take longer than a fifth of a second.",
        ]}
        avoid={[
          "A task with a known length: use Progress.",
          "A button that is working: put a spinner inside the button. See Button.",
          "Content that failed to load: use Load error.",
          "A list that loaded and is empty: use Empty state.",
        ]}
      />
      <Section
        title="Nothing, a skeleton or a spinner"
        note="Choose by how long the wait is and whether you know what will appear."
      >
        <Facts
          columns={["Show", "When", "Example"]}
          rows={[
            [
              "Nothing",
              "For the first 200 ms. Wrap the loader in DelayedLoading and quick loads never flash.",
              "A settings list that opens at once",
            ],
            [
              "Skeleton",
              "The wait is longer and you know the shape: rows, a card, a page header.",
              "Chat rows in the sidebar",
            ],
            [
              "Spinner and a short line",
              "One line or one value, or a shape that you cannot predict.",
              "Loading connection settings…",
            ],
            [
              "Progress",
              "The task has a length, and you can say how far along it is.",
              "Importing 3 of 5 chats",
            ],
          ]}
        />
      </Section>
      <Example
        source={loadingSource}
        note="Choose Reload. Nothing shows for 200 ms, then the skeleton fades in. Give the group a name with role and aria-label, and hide each block with aria-hidden."
      >
        <LoadingExample />
      </Example>
      <Section
        title="Shapes"
        note="A skeleton is a plain block, so you size it. Vary the widths so rows look like text, and match the size of what will replace it. It pulses while it waits, and holds still when the person has asked for reduced motion."
      >
        <Stage>
          <SpecimenGrid minWidth="14rem">
            <Specimen label="Rows of text">
              <div className="flex w-full flex-col gap-3">
                <Skeleton aria-hidden className="h-3 w-3/4" />
                <Skeleton aria-hidden className="h-3 w-1/2" />
                <Skeleton aria-hidden className="h-3 w-2/3" />
              </div>
            </Specimen>
            <Specimen label="Row with an icon and two lines">
              <div className="flex w-full items-center gap-3">
                <Skeleton aria-hidden className="size-8 shrink-0" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton aria-hidden className="h-3 w-2/3" />
                  <Skeleton aria-hidden className="h-2 w-1/3" />
                </div>
              </div>
            </Specimen>
            <Specimen label="Card or preview">
              <Skeleton aria-hidden className="h-24 w-full rounded-2xl" />
            </Specimen>
            <Specimen label="Spinner and a short line">
              <p
                role="status"
                className="flex h-8 items-center gap-2 text-xs text-subtle-foreground"
              >
                <Icon
                  name="Spinner"
                  aria-hidden="true"
                  className="size-3.5 animate-spin"
                />
                Loading connection settings…
              </p>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
    </CatalogPage>
  );
}
