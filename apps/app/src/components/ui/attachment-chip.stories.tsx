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
} from "../../../.ladle/catalog/catalog-page";
import { AttachmentChipExample } from "../../../.ladle/catalog/examples/attachment-chip";
import attachmentChipSource from "../../../.ladle/catalog/examples/attachment-chip.tsx?raw";

export default { title: "components/Attachment chip" };

const NOOP = () => undefined;

/** An inline image keeps the page free of network calls. */
const THUMBNAIL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' fill='%23e2e8f0'/%3E%3Crect x='3' y='4' width='18' height='4' rx='1' fill='%2394a3b8'/%3E%3Crect x='3' y='11' width='10' height='3' rx='1' fill='%23cbd5e1'/%3E%3Crect x='3' y='16' width='14' height='3' rx='1' fill='%23cbd5e1'/%3E%3C/svg%3E";

const FILES = [
  "error-log.txt",
  "sidebar-before.png",
  "trace.json",
  "design-system-notes.md",
  "migration.sql",
  "package.json",
  "screenshot-2026-12-16-at-09.41.png",
];

export function Overview() {
  return (
    <CatalogPage id="attachment-chip">
      <Guide
        use={[
          "One file that is waiting to be sent, such as under a text area.",
          "Showing how an upload is going: ready, uploading or failed.",
          "Letting the person remove a file, cancel its upload or retry it.",
        ]}
        avoid={[
          "Taking a file in the first place: use File drop zone.",
          "A file that was already sent: show it in the message.",
          "A word that labels something: use Badge and pill.",
        ]}
      />
      <Example
        source={attachmentChipSource}
        note="The chip only draws what you tell it. Your code keeps the list, runs the upload and passes the status. Try Retry and the remove buttons."
      >
        <AttachmentChipExample />
      </Example>
      <Section
        title="States"
        note="The status decides the picture, the text and the buttons. Pass onRemove to show the remove button, and onRetry inside a failed status to show Retry."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Ready, with a thumbnail">
              <AttachmentChip
                name="sidebar-before.png"
                detail="412 KB"
                thumbnailSrc={THUMBNAIL}
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Ready, without one">
              <AttachmentChip
                name="error-log.txt"
                detail="18 KB"
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Uploading, amount known">
              <AttachmentChip
                name="trace.json"
                detail="2.4 MB"
                status={{ phase: "uploading", progress: 45 }}
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Uploading, amount not known">
              <AttachmentChip
                name="trace.json"
                detail="2.4 MB"
                status={{ phase: "uploading" }}
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Uploading a picture">
              <AttachmentChip
                name="sidebar-before.png"
                thumbnailSrc={THUMBNAIL}
                status={{ phase: "uploading", progress: 70 }}
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Failed, with retry">
              <AttachmentChip
                name="trace.json"
                status={{
                  phase: "failed",
                  message: "Upload failed",
                  onRetry: NOOP,
                }}
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Failed, no retry">
              <AttachmentChip
                name="dump.sql"
                status={{ phase: "failed", message: "Over the 25 MB limit" }}
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Ready, disabled">
              <AttachmentChip
                name="error-log.txt"
                detail="18 KB"
                disabled
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Failed, disabled">
              <AttachmentChip
                name="trace.json"
                status={{
                  phase: "failed",
                  message: "Upload failed",
                  onRetry: NOOP,
                }}
                disabled
                onRemove={NOOP}
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <p className="max-w-2xl text-sm text-muted-foreground">
          A failed chip always shows the warning glyph in place of the
          thumbnail, and a screen reader hears its message. While uploading, the
          thumbnail fades and a thin bar runs along the bottom edge. The remove
          button looks the same, but a screen reader hears Cancel upload.
        </p>
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch sizes. A chip is at most 256 px wide, and a failed one 320 px, so its message fits."
      >
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            ["Chip", "32 px high", "40 px high"],
            ["Failed chip", "40 px high", "46 px high"],
            ["Remove button", "20 px", "36 px"],
            ["Retry button", "20 px high", "36 px high"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="The name is cut with an ellipsis and the full name is the tooltip. The size stays visible. A failed chip puts its message under the name, on up to two lines."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Long name">
              <AttachmentChip
                name="screenshot-2026-12-16-at-09.41.27-sidebar-overflow-bug.png"
                detail="1.2 MB"
                onRemove={NOOP}
              />
            </Specimen>
            <Specimen label="Long name, failed">
              <AttachmentChip
                name="screenshot-2026-12-16-at-09.41.27-sidebar-overflow-bug.png"
                status={{
                  phase: "failed",
                  message: "Upload failed: the connection was reset",
                  onRetry: NOOP,
                }}
                onRemove={NOOP}
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="A group"
        note="Chips sit in a row that wraps. Give the row a gap of 2."
      >
        <Stage>
          <div className="flex flex-wrap gap-2">
            {FILES.map((name, index) => (
              <AttachmentChip
                key={name}
                name={name}
                detail={`${(index + 1) * 14} KB`}
                thumbnailSrc={name.endsWith(".png") ? THUMBNAIL : undefined}
                status={
                  index === 2
                    ? { phase: "uploading", progress: 60 }
                    : index === 5
                      ? {
                          phase: "failed",
                          message: "Upload failed",
                          onRetry: NOOP,
                        }
                      : undefined
                }
                onRemove={NOOP}
              />
            ))}
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves to Retry, when it shows, then to the remove button. The chip itself is skipped.",
            ],
            [
              "Return or Space",
              "Presses the focused button. Retry starts the upload again. Remove or Cancel takes the file off the list.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
