import type { Config } from "./contract";
import type { PickerState } from "./picker-state";

export function serializeDraft(picker: PickerState, config: Config | null) {
  return JSON.stringify(
    {
      version: 1,
      kind: picker.kind,
      active: "active" in picker ? picker.active : null,
      config,
      notes: picker.notes.map(({ id, comment, snapshot, screenshot, pasted }) => ({
        id,
        comment,
        snapshot,
        screenshot,
        pasted,
      })),
    },
    null,
    2,
  );
}

export function downloadDraft(picker: PickerState, config: Config | null) {
  const blob = new Blob([serializeDraft(picker, config)], { type: "application/json" });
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
