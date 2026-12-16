import { Button } from "@omnyo/shared-ui/button";
import {
  EmptyState,
  EmptyStateBlock,
  EmptyStatePanel,
} from "@omnyo/shared-ui/empty-state";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  CatalogPage,
  Example,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { EmptyStateExample } from "../../../.ladle/catalog/examples/empty-state";
import emptyStateSource from "../../../.ladle/catalog/examples/empty-state.tsx?raw";

export default {
  title: "components/Empty state",
};

export function Overview() {
  return (
    <CatalogPage id="empty-state">
      <Guide
        use={[
          "A list, panel or page that loaded fine and has nothing in it.",
          "A search or filter that matched nothing.",
          "A panel that cannot show anything, when you can say why and what to do (error tone).",
        ]}
        avoid={[
          "Content that failed to load, inside a page that has other content: use Load error.",
          "A problem next to content that is still there: use Notice.",
          "A wait for content that is on its way: use Loading.",
        ]}
      />
      <Example
        source={emptyStateSource}
        note="Say why it is empty in the title, and what to do next in the description. Add a button only when there is something to press."
      >
        <EmptyStateExample />
      </Example>
      <Section
        title="Variants"
        note="Pick the size by how much room the empty place has. Block is for a whole panel or page, panel for one section of a page, and the plain line for a short list."
      >
        <Stage className="flex flex-col gap-6">
          <Specimen label="EmptyStateBlock: a whole panel that is empty">
            <div className="w-full rounded-2xl border border-border">
              <EmptyStateBlock
                icon="Archive"
                title="Nothing archived yet"
                description="Threads you archive land here. Restore one to put it back in the sidebar."
              />
            </div>
          </Specimen>
          <Specimen label="EmptyStateBlock, error tone: a panel that cannot show anything">
            <div className="w-full rounded-2xl border border-border">
              <EmptyStateBlock
                icon="Globe"
                tone="error"
                title="This server isn’t answering"
                description="Nothing is listening on localhost:61423 yet. Start the dev server, then try again."
                actions={
                  <>
                    <Button size="sm">
                      <Icon name="RotateCcw" aria-hidden="true" />
                      Try again
                    </Button>
                    <Button size="sm" variant="ghost">
                      Open in browser
                    </Button>
                  </>
                }
              />
            </div>
          </Specimen>
          <Specimen label="EmptyStateBlock without an icon: a quiet page">
            <div className="w-full rounded-2xl border border-border">
              <EmptyStateBlock
                title="Nothing needs you"
                description="Chats that ask for you, fail or finish unread show up here."
              />
            </div>
          </Specimen>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="EmptyStatePanel: one section of a page">
              <EmptyStatePanel className="w-full">
                Plans, mockups, and files you open will show up here.
              </EmptyStatePanel>
            </Specimen>
            <Specimen label="EmptyState: one line in a short list">
              <EmptyState
                icon="Search"
                message="No files match “config”."
                className="py-2"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="The text of a block is held to a narrow column and wraps. Keep the title to one sentence."
      >
        <Stage>
          <div className="w-full rounded-2xl border border-border">
            <EmptyStateBlock
              icon="Search"
              title="No archived chats match “design-system-library-follow-ups-for-the-sidebar-and-settings”"
              description="Try fewer words, or clear the search to see everything you’ve archived."
              actions={
                <Button size="sm" variant="outline">
                  Clear search
                </Button>
              }
            />
          </div>
        </Stage>
      </Section>
    </CatalogPage>
  );
}
