import { createRoot } from "react-dom/client";
import { useState } from "react";
import { loadFilePreview } from "@/lib/api";
import { PdfViewer } from "@/components/secondary-panel/pdf/PdfViewer";
import "../../src/app-entry.css";

function Fixture() {
  const [file, setFile] = useState(null);

  async function open() {
    setFile(await loadFilePreview({ path: "selection.pdf", url: "/pdf" }));
  }

  return (
    <>
      <button
        className="text-sm"
        onClick={() => (file ? setFile(null) : open())}
      >
        {file ? "Close" : "Open"}
      </button>
      {file?.kind === "pdf" && <PdfViewer file={file} onRefresh={open} />}
    </>
  );
}

createRoot(document.getElementById("root")).render(<Fixture />);
