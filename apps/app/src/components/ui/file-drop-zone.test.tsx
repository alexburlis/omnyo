// @vitest-environment jsdom
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileDropZone, type ChosenFile } from "@omnyo/shared-ui/file-drop-zone";

afterEach(cleanup);

function Zone() {
  const [file, setFile] = useState<ChosenFile | null>({
    name: "logo.svg",
    size: 2048,
  });

  return (
    <FileDropZone
      file={file}
      onFileSelect={setFile}
      onClear={() => setFile(null)}
    />
  );
}

function fileOf(name: string, bytes = 10): File {
  return new File(["x".repeat(bytes)], name);
}

function drop(target: Element, files: File[]) {
  fireEvent.drop(target, { dataTransfer: { files, types: ["Files"] } });
}

function zoneOf(container: HTMLElement): HTMLElement {
  const label = container.querySelector("label");

  if (label === null) throw new Error("The drop zone is not on screen.");

  return label;
}

function fileInputOf(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');

  if (input === null) throw new Error("The file input is not on screen.");

  return input;
}

function ManyZone({
  initial = [],
  maxFiles,
  onFileReject,
}: {
  initial?: ChosenFile[];
  maxFiles?: number;
  onFileReject?: (message: string) => void;
}) {
  const [files, setFiles] = useState<ChosenFile[]>(initial);

  return (
    <FileDropZone
      multiple
      accept=".md"
      maxBytes={100}
      maxFiles={maxFiles}
      hint="Markdown, up to 100 B each"
      files={files}
      onFilesSelect={(added) =>
        setFiles((current) => [
          ...current,
          ...added.map(({ name, size }) => ({ name, size })),
        ])
      }
      onRemove={(index) =>
        setFiles((current) => current.filter((_, at) => at !== index))
      }
      onFileReject={onFileReject}
    />
  );
}

const THREE: ChosenFile[] = [
  { name: "plan.md", size: 40 },
  { name: "notes.md", size: 50 },
  { name: "todo.md", size: 60 },
];

it("moves keyboard focus from Remove to the empty zone", () => {
  const { container } = render(<Zone />);
  const remove = screen.getByRole("button", { name: "Remove logo.svg" });
  remove.focus();
  fireEvent.click(remove);

  expect(document.activeElement).toBe(fileInputOf(container));
});

it("moves keyboard focus from the single zone to Remove once a file is chosen", () => {
  const { container } = render(<Zone />);
  fireEvent.click(screen.getByRole("button", { name: "Remove logo.svg" }));
  fileInputOf(container).focus();
  fireEvent.change(fileInputOf(container), {
    target: { files: [fileOf("icon.svg")] },
  });

  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Remove icon.svg" }),
  );
});

it("keeps focus on the zone when the chosen files fill the list", () => {
  const { container } = render(
    <ManyZone initial={THREE.slice(0, 2)} maxFiles={3} />,
  );

  const input = fileInputOf(container);
  input.focus();
  fireEvent.change(input, { target: { files: [fileOf("todo.md")] } });

  expect(zoneOf(container).textContent).toContain("3 of 3 files added");
  expect(input.disabled).toBe(false);
  expect(document.activeElement).toBe(input);
});

it("takes no file and says why when several are dropped on a single zone", () => {
  const onFileSelect = vi.fn();
  const onFileReject = vi.fn();

  const { container } = render(
    <FileDropZone
      file={null}
      onFileSelect={onFileSelect}
      onFileReject={onFileReject}
    />,
  );

  drop(zoneOf(container), [fileOf("a.md"), fileOf("b.md"), fileOf("c.md")]);

  expect(onFileSelect).not.toHaveBeenCalled();
  expect(onFileReject).toHaveBeenCalledExactlyOnceWith(
    "Choose one file. You dropped 3.",
  );
});

it("keeps the single zone's messages for one file", () => {
  const onFileReject = vi.fn();

  const { container } = render(
    <FileDropZone
      accept=".md"
      maxBytes={100}
      hint="Markdown only"
      file={null}
      onFileSelect={vi.fn()}
      onFileReject={onFileReject}
    />,
  );

  drop(zoneOf(container), [fileOf("photo.png")]);
  drop(zoneOf(container), [fileOf("big.md", 2048)]);

  expect(onFileReject.mock.calls).toEqual([
    ["photo.png is not a supported file. Markdown only"],
    ["big.md is 2.0 KB. Choose a file no larger than 100 B."],
  ]);
});

it("asks for files in the plural in multiple mode", () => {
  const { container } = render(<ManyZone />);

  expect(zoneOf(container).textContent).toContain("Drop files here");
  expect(zoneOf(container).textContent).toContain("choose files");
  expect(fileInputOf(container).multiple).toBe(true);
});

it("keeps the good files and names the ones left out in one message", () => {
  const onFileReject = vi.fn();
  const { container } = render(<ManyZone onFileReject={onFileReject} />);

  drop(zoneOf(container), [
    fileOf("plan.md"),
    fileOf("photo.png"),
    fileOf("notes.md"),
    fileOf("big.md", 2048),
    fileOf("song.mp3"),
  ]);

  const rows = within(screen.getByRole("list")).getAllByRole("listitem");

  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("plan.md"),
    expect.stringContaining("notes.md"),
  ]);
  expect(onFileReject).toHaveBeenCalledExactlyOnceWith(
    "photo.png and song.mp3 are not supported files. big.md is 2.0 KB. Choose a file no larger than 100 B. Markdown, up to 100 B each",
  );
});

it("adds files chosen with the file chooser", () => {
  const { container } = render(<ManyZone />);

  fireEvent.change(fileInputOf(container), {
    target: { files: [fileOf("plan.md"), fileOf("notes.md")] },
  });

  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

it("keeps what fits under maxFiles and says how many were left out", () => {
  const onFileReject = vi.fn();

  const { container } = render(
    <ManyZone
      initial={THREE.slice(0, 1)}
      maxFiles={3}
      onFileReject={onFileReject}
    />,
  );

  drop(zoneOf(container), [
    fileOf("a.md"),
    fileOf("b.md"),
    fileOf("c.md"),
    fileOf("d.md"),
  ]);

  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(onFileReject).toHaveBeenCalledExactlyOnceWith(
    "You can add 3 files at most, so 2 were left out.",
  );
});

it("says the list is full, takes no more files and keeps the rows usable", () => {
  const onFileReject = vi.fn();

  const { container } = render(
    <ManyZone initial={THREE} maxFiles={3} onFileReject={onFileReject} />,
  );

  expect(zoneOf(container).textContent).toContain("3 of 3 files added");
  expect(fileInputOf(container).getAttribute("aria-disabled")).toBe("true");
  expect(fireEvent.click(fileInputOf(container))).toBe(false);

  drop(zoneOf(container), [fileOf("extra.md")]);

  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(onFileReject).toHaveBeenCalledExactlyOnceWith(
    "You can add 3 files at most, so 1 was left out. Remove a file to add another.",
  );

  const remove = screen.getByRole("button", { name: "Remove notes.md" });
  remove.focus();

  expect(document.activeElement).toBe(remove);
});

it("moves focus after Remove to the next row, then the previous one, then the zone", () => {
  const { container } = render(<ManyZone initial={THREE} />);

  const removeOf = (name: string) =>
    screen.getByRole("button", { name: `Remove ${name}` });

  const notes = removeOf("notes.md");
  removeOf("plan.md").focus();
  fireEvent.click(removeOf("plan.md"));

  expect(document.activeElement).toBe(notes);

  removeOf("todo.md").focus();
  fireEvent.click(removeOf("todo.md"));

  expect(document.activeElement).toBe(removeOf("notes.md"));

  fireEvent.click(removeOf("notes.md"));

  expect(document.activeElement).toBe(fileInputOf(container));
  expect(screen.queryByRole("list")).toBeNull();
});

it("refuses props from the other mode when type-checked", () => {
  const mixed = [
    // @ts-expect-error onRemove belongs to multiple mode.
    <FileDropZone file={null} onFileSelect={vi.fn()} onRemove={vi.fn()} />,
    // @ts-expect-error file belongs to single mode.
    <FileDropZone
      multiple
      file={null}
      files={[]}
      onFilesSelect={vi.fn()}
      onRemove={vi.fn()}
    />,
    // @ts-expect-error multiple mode needs onRemove.
    <FileDropZone multiple files={[]} onFilesSelect={vi.fn()} />,
  ];

  expect(mixed).toHaveLength(3);
});
