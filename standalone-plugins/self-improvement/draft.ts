import type { Config } from "./contract";
import type { PickerState } from "./picker-state";

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onabort = () => reject(new Error("Reading image cancelled"));
    reader.onerror = () => reject(reader.error ?? new Error("Unreadable image"));
    reader.readAsDataURL(file);
  });
}

export async function serializeDraft(picker: PickerState, config: Config | null) {
  return JSON.stringify(
    {
      version: 1,
      kind: picker.kind,
      active: "active" in picker ? picker.active : null,
      config,
      notes: await Promise.all(
        picker.notes.map(async ({ id, comment, mentions, snapshot, screenshot, pasted }) => ({
          id,
          comment,
          mentions,
          snapshot,
          screenshot,
          pasted: await Promise.all(
            pasted.map(async ({ path, alias, name, source }) => ({
              id: path,
              alias,
              name,
              type: source instanceof File ? source.type : "image/png",
              url: source instanceof File ? await readImage(source) : source,
            })),
          ),
        })),
      ),
    },
    null,
    2,
  );
}

export async function downloadDraft(picker: PickerState, config: Config | null) {
  const blob = new Blob([await serializeDraft(picker, config)], { type: "application/json" });
  const url = URL.createObjectURL(blob);

  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = "Omnyo-Customizer-draft.json";
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
