import { useEffect, useRef, useState, type ReactNode } from "react";
import { FileDropZone, type ChosenFile } from "@omnyo/shared-ui/file-drop-zone";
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
import { FileDropZoneExample } from "../../../.ladle/catalog/examples/file-drop-zone";
import fileDropZoneSource from "../../../.ladle/catalog/examples/file-drop-zone.tsx?raw";
import { FileDropZoneMultipleExample } from "../../../.ladle/catalog/examples/file-drop-zone-multiple";
import fileDropZoneMultipleSource from "../../../.ladle/catalog/examples/file-drop-zone-multiple.tsx?raw";

export default { title: "components/File drop zone" };

const WORKFLOW: ChosenFile = {
  name: "weekly-content-feed.omnyoworkflow",
  size: 18_420,
};

const LONG_FILE: ChosenFile = {
  name: "release-review-for-every-connected-machine-and-plugin.omnyoworkflow",
  size: 204_800,
};

function Zone({
  initial = null,
  busy,
  disabled,
  title = "Drop a workflow file here",
  hint = ".omnyoworkflow, up to 256 KB",
}: {
  initial?: ChosenFile | null;
  busy?: boolean;
  disabled?: boolean;
  title?: string;
  hint?: string;
}) {
  const [file, setFile] = useState(initial);

  return (
    <FileDropZone
      accept=".omnyoworkflow"
      maxBytes={256 * 1024}
      file={file}
      busy={busy}
      disabled={disabled}
      title={title}
      hint={hint}
      className="w-full"
      onFileSelect={(next) => setFile({ name: next.name, size: next.size })}
      onClear={() => setFile(null)}
    />
  );
}

const SCREENSHOTS: ChosenFile[] = [
  { name: "crash-report.log", size: 48_210 },
  { name: "settings-window.png", size: 1_284_096 },
  { name: "sidebar-overlap.png", size: 902_144 },
];

function ManyZone({
  initial = [],
  busy,
}: {
  initial?: ChosenFile[];
  busy?: boolean;
}) {
  const [files, setFiles] = useState(initial);

  return (
    <FileDropZone
      multiple
      accept=".log,.txt,image/*"
      maxBytes={5 * 1024 * 1024}
      maxFiles={3}
      files={files}
      busy={busy}
      title="Drop logs or screenshots here"
      hint="Up to 5 MB each and 3 in all"
      className="w-full"
      onFilesSelect={(added) =>
        setFiles((current) => [
          ...current,
          ...added.map(({ name, size }) => ({ name, size })),
        ])
      }
      onRemove={(index) =>
        setFiles((current) => current.filter((_, at) => at !== index))
      }
    />
  );
}

/**
 * Whether a file is being dragged over the zone is internal state. This sends
 * the zone the same `dragenter` event the browser sends, so the zone enters it
 * on its own.
 */
function DraggedOverZone({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const data = new DataTransfer();
    data.items.add(new File(["{}"], WORKFLOW.name));

    ref.current?.querySelector("label")?.dispatchEvent(
      new DragEvent("dragenter", {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
      }),
    );
  }, []);

  return (
    <div ref={ref} className="w-full">
      {children}
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="file-drop-zone">
      <Guide
        use={[
          "One file that is dropped or chosen, such as a workflow or an icon.",
          "Several files for a form, such as logs and screenshots for a bug report: pass multiple.",
          "A file you can check by its extension and size before using it.",
        ]}
        avoid={[
          "Several files for a chat message: see Attachments.",
          "A path on a machine: use Text field.",
        ]}
      />
      <Example
        source={fileDropZoneSource}
        note="The zone checks the file and tells you through onFileReject. It draws no error itself, so show the message under it. Drop a file, or choose one, to try it."
      >
        <FileDropZoneExample />
      </Example>
      <Example
        title="Several files"
        source={fileDropZoneMultipleSource}
        note="With multiple, the zone stays so more files can be added, and the chosen files are listed under it. Files that pass are kept; onFileReject gets one message for the rest. Once maxFiles are chosen, the zone says so and takes no more."
      >
        <FileDropZoneMultipleExample />
      </Example>
      <Section
        title="States"
        note="Busy and disabled look the same while no file is chosen, and neither accepts a drop. Once a file is chosen, busy shows a spinner and Checking."
      >
        <Stage>
          <SpecimenGrid minWidth="15rem">
            <Specimen label="Rest">
              <Zone />
            </Specimen>
            <Specimen label="Hover">
              <Force state="hover">
                <Zone />
              </Force>
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus" target="input">
                <Zone />
              </Force>
            </Specimen>
            <Specimen label="A file is over it">
              <DraggedOverZone>
                <Zone />
              </DraggedOverZone>
            </Specimen>
            <Specimen label="Disabled">
              <Zone disabled />
            </Specimen>
            <Specimen label="File chosen">
              <Zone initial={WORKFLOW} />
            </Specimen>
            <Specimen label="Checking the file">
              <Zone initial={WORKFLOW} busy />
            </Specimen>
            <Specimen label="Several files chosen">
              <ManyZone initial={SCREENSHOTS.slice(0, 2)} />
            </Specimen>
            <Specimen label="Several files, list full">
              <ManyZone initial={SCREENSHOTS} />
            </Specimen>
            <Specimen label="Checking several files">
              <ManyZone initial={SCREENSHOTS.slice(0, 2)} busy />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="What it checks"
        note="Each check refuses the file and calls onFileReject with a sentence. The file is not chosen. With multiple, the files that pass are still chosen, and one message names the rest and why."
      >
        <Facts
          columns={["Prop", "What it does"]}
          rows={[
            [
              "accept",
              "Extensions such as .omnyoworkflow, types such as image/png, or groups such as image/*, separated by commas. Also filters the file chooser.",
            ],
            [
              "maxBytes",
              "Refuses a larger file, and names its size and the limit.",
            ],
            [
              "hint",
              "A small line in the zone, read aloud with it. Say what is allowed. It is also added to the message for a file of the wrong type.",
            ],
            [
              "multiple",
              "Without it, several files dropped at once are all refused with “Choose one file. You dropped 3.”",
            ],
            [
              "maxFiles",
              "With multiple, keeps the files that fit and says how many were left out. A full list stops taking files until one is removed.",
            ],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long file name is cut with an ellipsis. A long title or hint wraps."
      >
        <Stage>
          <SpecimenGrid minWidth="15rem">
            <Specimen label="Long file name">
              <div className="w-full max-w-64">
                <Zone initial={LONG_FILE} />
              </div>
            </Specimen>
            <Specimen label="Long title and hint">
              <div className="w-full max-w-64">
                <Zone
                  title="Drop the exported workflow file for this project here"
                  hint="Only .omnyoworkflow files up to 256 KB, exported from this version of Omnyo"
                />
              </div>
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
              "Moves to the zone. Once a file is chosen, the zone is replaced by the file and its Remove button. With multiple, the zone stays and Tab then moves through each file's Remove.",
            ],
            [
              "Return or Space on the zone",
              "Opens the file chooser, unless the list is full. After one file is chosen, focus moves to its Remove button.",
            ],
            [
              "Return or Space on Remove",
              "Removes the file. Focus moves to the next file's Remove, else the previous one, else the zone.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
