import { useState } from "react";
import {
  renameError,
  type RenameController,
  type RenameSession,
} from "@omnyo/shared-ui/inline-rename";
import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";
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
import { InlineRenameExample } from "../../../.ladle/catalog/examples/inline-rename";
import inlineRenameSource from "../../../.ladle/catalog/examples/inline-rename.tsx?raw";

export default { title: "components/Inline rename" };

const NAME = "Fix the flaky auth test";

const LONG_NAME =
  "Move every worktree the release script created on the studio server into the archive folder";

const NEVER_SAVED = new Promise<boolean>(() => {});

/**
 * A session as the controller holds it while the editor is open. The editor
 * draws whatever the session says, so each state is a different session.
 */
function sessionWith(overrides: Partial<RenameSession>): RenameSession {
  return {
    kind: "thread",
    id: "chat-1",
    name: NAME,
    label: "Chat name",
    onSave: async () => undefined,
    ownerKey: "catalog",
    draft: NAME,
    pending: null,
    error: null,
    cannotRetry: false,
    ...overrides,
  };
}

/** Holds the editor open, so a state can be seen without the save finishing. */
function OpenEditor({
  overrides = {},
  fitContent = false,
}: {
  overrides?: Partial<RenameSession>;
  fitContent?: boolean;
}) {
  const [draft, setDraft] = useState(overrides.draft ?? NAME);

  const session = sessionWith({ ...overrides, draft });

  const controller: RenameController = {
    session,
    start: async () => undefined,
    save: async () => false,
    cancel: () => undefined,
    change: setDraft,
  };

  return (
    <div className={session.error === null ? "w-full" : "w-full pb-9"}>
      <div
        className={
          fitContent
            ? "flex h-9 w-fit max-w-full items-center rounded-lg border border-border px-3 text-sm"
            : "flex h-9 w-full items-center rounded-lg border border-border px-3 text-sm"
        }
      >
        <InlineRenameEditor
          session={session}
          controller={controller}
          fitContent={fitContent}
        />
      </div>
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="inline-rename">
      <Guide
        use={[
          "Renaming something where its name is already on screen, such as a chat title in a header or a row in the sidebar.",
        ]}
        avoid={[
          "Renaming something whose name is not on screen to click: use Rename dialog.",
          "A narrow phone header with no room to type: use Rename dialog.",
          "A name inside a form: use Text field.",
        ]}
      />
      <Example
        source={inlineRenameSource}
        note="Double-click the name or press Rename. The text is selected, Return saves it and Esc keeps the old name."
      >
        <InlineRenameExample />
      </Example>
      <Section
        title="States"
        note="The editor draws whatever its session says. These are held open; in the app, saving and errors come from the controller."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Editing">
              <OpenEditor />
            </Specimen>
            <Specimen label="Saving">
              <OpenEditor overrides={{ pending: NEVER_SAVED }} />
            </Specimen>
            <Specimen label="Empty name">
              <OpenEditor
                overrides={{ draft: "", error: "Name cannot be empty." }}
              />
            </Specimen>
            <Specimen label="Save failed, can retry">
              <OpenEditor
                overrides={renameError(new Error("offline"), "thread")}
              />
            </Specimen>
            <Specimen label="Save failed, cannot retry">
              <OpenEditor overrides={renameError({ status: 404 }, "thread")} />
            </Specimen>
            <Specimen label="Can go back to the automatic name">
              <OpenEditor
                overrides={{ onClear: async () => undefined, name: NAME }}
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Width"
        note="By default the field fills the space beside it. Pass fitEditorToContent to useInlineRename and it is as wide as its text, for a title that sits next to other items."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Fills the row">
              <OpenEditor />
            </Specimen>
            <Specimen label="Fits its text">
              <OpenEditor fitContent />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="A long name scrolls inside the field and never wraps."
      >
        <Stage>
          <div className="w-full max-w-64">
            <OpenEditor overrides={{ draft: LONG_NAME, name: LONG_NAME }} />
          </div>
        </Stage>
      </Section>
      <Section
        title="Error messages"
        note="The editor shows these messages under the field. Pass optimistic to useRenameController to close the editor at once and handle a failure in onSaveError, as the sidebar does."
      >
        <Facts
          columns={["When", "Message"]}
          rows={[
            ["The name is empty", "Name cannot be empty."],
            [
              "The name is longer than maxLength",
              "Name must be N characters or fewer, where N is maxLength.",
            ],
            [
              "A section has that name already",
              "A section with this name already exists.",
            ],
            ["The server answers 404 or 410", "This item no longer exists."],
            [
              "The server answers 401 or 403",
              "You do not have permission to rename this item.",
            ],
            ["Anything else", "Could not save the name. Try again."],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Return", "Saves the name."],
            [
              "Esc",
              "Closes the editor and keeps the old name. Not while saving.",
            ],
            [
              "Tab, or a click elsewhere",
              "Saves the name, unless focus moves to the button that goes back to the automatic name.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
