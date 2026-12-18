import { AttachmentChip } from "@omnyo/shared-ui/attachment-chip";
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "./catalog-page";
import { AttachmentsExample, type PendingFile } from "./examples/attachments";
import attachmentsSource from "./examples/attachments.tsx?raw";

export default { title: "patterns/Attachments" };

const MIXED: readonly PendingFile[] = [
  { id: "1", name: "error-log.txt", phase: "ready" },
  {
    id: "2",
    name: "recording.mov",
    phase: "failed",
    message: "Timed out",
    canRetry: true,
  },
  { id: "3", name: "settings.json", phase: "ready" },
  {
    id: "4",
    name: "core-dump.bin",
    phase: "failed",
    message: "Over 25 MB",
    canRetry: false,
  },
];

const MANY: readonly PendingFile[] = [
  {
    id: "1",
    name: "coordinator-websocket-reconnect-after-sleep-full-trace.json",
    phase: "ready",
  },
  { id: "2", name: "sidebar-rows-before.png", phase: "ready" },
  { id: "3", name: "sidebar-rows-after.png", phase: "ready" },
  { id: "4", name: "build-box-notarize.log", phase: "ready" },
  { id: "5", name: "release-1.0.368.diff", phase: "ready" },
  { id: "6", name: "package-lock.json", phase: "ready" },
];

const noop = () => undefined;

export function Overview() {
  return (
    <CatalogPage id="attachments">
      <Guide
        use={[
          "Files someone adds to a message or a report before it is sent.",
          "Showing each file's upload, and a way to retry or remove it.",
        ]}
        avoid={[
          "One file for a setting, such as a project icon: use File drop zone.",
          "Progress of a task that is not an upload: use Progress.",
        ]}
      />
      <Example
        source={attachmentsSource}
        note="Add files with the plus button or the drop zone. Each upload runs on its own. Retry or remove a failed file, or send without it."
      >
        <AttachmentsExample defaultFiles={MIXED} />
      </Example>
      <Section
        title="A failed file never blocks the others"
        note="The example above has two failed files, and Send is still on."
      >
        <Facts
          columns={["When", "What happens"]}
          rows={[
            [
              "One file fails",
              "The others keep uploading. Its chip turns red and says why.",
            ],
            [
              "Send",
              "On while at least one file is ready. It sends the ready files only. Failed files stay to be retried or removed.",
            ],
            [
              "Retry",
              "Offer it only when trying again can work. A file over the size limit gets none.",
            ],
          ]}
        />
      </Section>
      <Section
        title="Every status"
        note="The chip draws each status from its status prop. While a file uploads, its remove button cancels the upload."
      >
        <Stage>
          <SpecimenGrid minWidth="15rem">
            <Specimen label="Ready">
              <AttachmentChip
                name="error-log.txt"
                detail="18 KB"
                onRemove={noop}
              />
            </Specimen>
            <Specimen label="Uploading, 40 percent">
              <AttachmentChip
                name="trace.json"
                status={{ phase: "uploading", progress: 40 }}
                onRemove={noop}
              />
            </Specimen>
            <Specimen label="Uploading, size unknown">
              <AttachmentChip
                name="trace.json"
                status={{ phase: "uploading" }}
                onRemove={noop}
              />
            </Specimen>
            <Specimen label="Failed, can retry">
              <AttachmentChip
                name="recording.mov"
                status={{
                  phase: "failed",
                  message: "Timed out",
                  onRetry: noop,
                }}
                onRemove={noop}
              />
            </Specimen>
            <Specimen label="Failed for good">
              <AttachmentChip
                name="core-dump.bin"
                status={{ phase: "failed", message: "Over 25 MB" }}
                onRemove={noop}
              />
            </Specimen>
            <Specimen label="Disabled while sending">
              <AttachmentChip
                name="error-log.txt"
                detail="18 KB"
                disabled
                onRemove={noop}
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            ["Chip", "32 px", "40 px"],
            ["Retry and Remove", "20 px", "36 px"],
            ["Attach and Send", "28 px", "36 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A chip is at most 256 px wide, or 320 px when it shows an error. A long name truncates and shows in full on hover, and chips wrap onto more lines."
      >
        <Stage>
          <AttachmentsExample defaultFiles={MANY} />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves through each file's Retry and Remove, then Attach and Send, then the drop zone.",
            ],
            ["Return or Space", "Presses the focused button."],
            [
              "Return or Space on the drop zone",
              "Opens the file chooser. The drop zone takes one file at a time; Attach takes several.",
            ],
            [
              "After Remove",
              "Focus moves to the next file's Remove, or the previous one after the last file, or Attach when none is left.",
            ],
            [
              "After Retry",
              "Focus moves to the same file's button, which now cancels the upload.",
            ],
            ["After Send", "Focus moves to the first file left, or Attach."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
