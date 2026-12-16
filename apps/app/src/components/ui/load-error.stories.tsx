import { LoadError } from "@omnyo/shared-ui/load-error";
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
import { LoadErrorExample } from "../../../.ladle/catalog/examples/load-error";
import loadErrorSource from "../../../.ladle/catalog/examples/load-error.tsx?raw";

export default { title: "components/Load error" };

const NOOP = () => undefined;

const ERROR_ID = "9f2c41e07ab84d3c8e15b6a0d7c3f452";

const LONG_PATH =
  "/Users/alex/worktrees/omnyo/claude--banner-narrow-widths/apps/app/src/components/promptbox/banner/WaitingToSendCard.tsx";

export function Overview() {
  return (
    <CatalogPage id="load-error">
      <Guide
        use={[
          "Content that should be here could not be fetched or drawn.",
          "A failure the person can retry, such as a slow machine or a crashed panel.",
          "A failure with an error ID that someone may need to quote.",
        ]}
        avoid={[
          "A panel that is empty, with nothing wrong: use Empty state.",
          "A problem next to content that is still showing: use Notice.",
          "The result of an action, such as a failed save: use a toast, with appToast from @/components/ui/app-toast in the app.",
        ]}
      />
      <Example
        source={loadErrorSource}
        note="Say what could not load in the title and why in the message. Pass onRetry only when trying again can work."
      >
        <LoadErrorExample />
      </Example>
      <Section
        title="Variants"
        note="Each part appears only when you give it something."
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="Message only: trying again cannot help">
            <LoadError
              className="w-full"
              title="Couldn’t read this file"
              message="It is larger than the 25 MB preview limit."
            />
          </Specimen>
          <Specimen label="With retry">
            <LoadError
              className="w-full"
              title="Couldn’t load chats"
              message="Mac Pro did not answer within 10 seconds."
              onRetry={NOOP}
            />
          </Specimen>
          <Specimen label="With a retry label for what it retries">
            <LoadError
              className="w-full"
              title="Couldn’t display this panel"
              message="The plugin threw while drawing."
              retryLabel="Retry panel"
              onRetry={NOOP}
            />
          </Specimen>
          <Specimen label="With an operation and an error ID">
            <LoadError
              className="w-full"
              title="Couldn’t load the diff"
              message={`Reading changes — The worktree is locked by another process · Error ID ${ERROR_ID}`}
              onRetry={NOOP}
            />
          </Specimen>
        </Stage>
        <Facts
          columns={["The message is", "It shows"]}
          rows={[
            [
              "reason · Error ID <32 hex digits>",
              "The reason, then the ID in small text. One click selects the whole ID.",
            ],
            [
              "operation — reason · Error ID <32 hex digits>",
              "The same, with the operation in small text above the ID.",
            ],
            ["Anything else", "The whole text, with no ID."],
          ]}
        />
      </Section>
      <Section
        title="States"
        note="The retry button is a Button, so it takes its hover, pressed and focus looks from there. See Button."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Retry, rest">
              <LoadError
                className="w-full"
                title="Couldn’t load chats"
                message="The server is not reachable."
                onRetry={NOOP}
              />
            </Specimen>
            <Specimen label="Retry, disabled while retrying">
              <LoadError
                className="w-full"
                title="Couldn’t load chats"
                message="The server is not reachable."
                retryLabel="Retrying"
                retryDisabled
                onRetry={NOOP}
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <p className="max-w-2xl text-sm text-muted-foreground">
          The box is a <code className="font-mono">role=&quot;alert&quot;</code>
          , so a screen reader reads it out when it appears.
        </p>
      </Section>
      <Section
        title="Long content"
        note="The message breaks anywhere, so a long path stays inside the box. Long titles wrap at spaces."
      >
        <Stage>
          <LoadError
            className="w-full"
            title="Couldn’t load the changed files in this worktree"
            message={`Reading ${LONG_PATH} — Permission denied · Error ID ${ERROR_ID}`}
            onRetry={NOOP}
          />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to the retry button, when there is one."],
            ["Return or Space", "Retries."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
