import type { Config, SavedSnapshotRef, SnapshotPayload, Target } from "./contract";
import { canSend, type Note, type PastedImage } from "./picker-state";
import { batchInput } from "./selection";

export type Destination = { config: Config; target: Target };

export function destination(config: Config | null, targets: Target[]): Destination | null {
  if (!config) return null;
  const target = targets.find((item) => item.id === config.environmentId);

  return target ? { config, target } : null;
}

type Services = {
  save: (snapshot: SnapshotPayload) => Promise<SavedSnapshotRef>;
  upload: (args: {
    projectId: string;
    clientFile: File;
  }) => Promise<{ type: string; path: string }>;
};

export class PreparationError extends Error {}

async function uploadImage(
  { url, name, type }: Omit<PastedImage, "id">,
  projectId: string,
  upload: Services["upload"],
) {
  const bytes = Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0));
  const image = await upload({ projectId, clientFile: new File([bytes], name, { type }) });

  if (image.type !== "localImage" || !image.path) throw new Error("Screenshot upload failed.");

  return image.path;
}

function noteImages({ screenshot, pasted }: Note, number: number): Omit<PastedImage, "id">[] {
  return screenshot.kind === "ready"
    ? [{ url: screenshot.url, name: `customizer-${number}.png`, type: "image/png" }, ...pasted]
    : pasted;
}

async function prepareChange(note: Note, number: number, projectId: string, services: Services) {
  const [[saved], images] = await Promise.all([
    Promise.allSettled([services.save(note.snapshot)]),
    Promise.allSettled(
      noteImages(note, number).map((image) => uploadImage(image, projectId, services.upload)),
    ),
  ]);

  if (saved.status === "rejected") {
    throw new PreparationError(`Couldn’t save the snapshot for change #${number}.`, {
      cause: saved.reason,
    });
  }

  const imagePaths = images.map((image) => {
    if (image.status === "rejected") {
      throw new PreparationError(`Couldn’t upload screenshot #${number}.`, { cause: image.reason });
    }

    return image.value;
  });

  return {
    comment: note.comment,
    selection: note.snapshot.selection,
    snapshot: saved.value,
    imagePaths,
  };
}

const CHANGES_IN_FLIGHT = 4;

export async function prepareBatch(
  notes: Note[],
  { target, config }: Destination,
  services: Services,
) {
  if (!canSend(notes)) throw new Error("Finish reviewing your changes.");

  const parts: Parameters<typeof batchInput>[0] = [];

  // Drain a failed group before unlocking the draft for edits or a retry.
  for (let start = 0; start < notes.length; start += CHANGES_IN_FLIGHT) {
    const group = notes.slice(start, start + CHANGES_IN_FLIGHT);

    const results = await Promise.allSettled(
      group.map((note, i) => prepareChange(note, start + i + 1, target.projectId, services)),
    );

    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      parts.push(result.value);
    }
  }

  return {
    projectId: target.projectId,
    providerId: config.providerId,
    model: config.model,
    reasoningLevel: config.reasoningLevel,
    environment: { type: "reuse" as const, environmentId: target.id },
    visibility: "visible" as const,
    input: batchInput(parts),
  };
}
