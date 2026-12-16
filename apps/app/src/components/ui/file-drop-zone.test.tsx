// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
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

it("moves keyboard focus from Remove to the empty zone", () => {
  const { container } = render(<Zone />);
  const remove = screen.getByRole("button", { name: "Remove logo.svg" });
  remove.focus();
  fireEvent.click(remove);

  expect(document.activeElement).toBe(
    container.querySelector('input[type="file"]'),
  );
});
