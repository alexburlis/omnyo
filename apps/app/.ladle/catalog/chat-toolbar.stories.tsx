import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  Stage,
} from "./catalog-page";
import { ChatToolbarExample } from "./examples/chat-toolbar";
import chatToolbarSource from "./examples/chat-toolbar.tsx?raw";

export default { title: "patterns/Chat toolbar" };

const LONG_DRAFT =
  "The release job on the build box fails at the notarize step since this morning. Read the last three CI logs, compare them with the run from Friday, and tell me which change on feat/design-system-library could have caused it before you touch anything.";

export function Overview() {
  return (
    <CatalogPage id="chat-toolbar">
      <Guide
        use={[
          "A box in your own panel where someone writes a message, with a few choices for it and a send button.",
          "A reply box in a plugin, or a prompt for a plugin's own tool.",
        ]}
        avoid={[
          "Writing to an Omnyo chat. The chat composer is the app's own component, not part of shared-ui. A plugin renders it with ThreadChat or experimental_NewThreadComposer from @omnyo/plugin-sdk/app.",
          "Choosing an Omnyo provider and model: experimental_ProviderModelPicker from @omnyo/plugin-sdk/app.",
          "One line of text: use Text field.",
        ]}
      />
      <Example
        source={chatToolbarSource}
        note="Type and press Return to send. While the run is busy, Stop takes the place of Send."
      >
        <ChatToolbarExample />
      </Example>
      <Section
        title="States"
        note="Send is the only filled control. It turns on when there is text or a file, and it is round, like the composer's."
      >
        <Stage className="flex flex-col gap-5">
          <Specimen label="Empty: Send is off">
            <ChatToolbarExample />
          </Specimen>
          <Specimen label="Ready to send">
            <ChatToolbarExample defaultText="Run the unit tests for the sidebar rows" />
          </Specimen>
          <Specimen label="Busy: Stop ends the run, and the next message can be written meanwhile">
            <ChatToolbarExample defaultRunning />
          </Specimen>
          <Specimen label="Disabled: the machine is offline">
            <ChatToolbarExample offline />
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Every control in the row is one height, so the row lines up. Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Control", "Mouse", "Touch"]}
          rows={[
            ["Attach, model and Send", "28 px", "36 px"],
            ["Attachment chip", "32 px", "40 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="The text area grows with the text up to 192 px, then scrolls."
      >
        <Stage>
          <ChatToolbarExample defaultText={LONG_DRAFT} />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Return", "Sends the message, unless a run is busy."],
            ["Shift and Return", "Starts a new line."],
            ["Tab", "Moves from the text area to Attach, the model and Send."],
            [
              "Return, Space or the arrows on the model",
              "Open the list. Up and Down arrows move, Return or Space picks one. On a phone the list opens as a sheet.",
            ],
            ["Esc", "Closes the model list and returns focus to the model."],
            [
              "Send and Stop",
              "Send turns into Stop in the same place, so focus stays on it. After Stop, focus moves to the text area.",
            ],
            ["Removing a file", "Moves focus to the text area."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
