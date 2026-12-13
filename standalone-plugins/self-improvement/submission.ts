import type { Config, SavedSnapshotRef, SnapshotPayload, Target } from "./contract";
import { canSend, type Note } from "./picker-state";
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

export async function prepareBatch(
  notes: Note[],
  { target, config }: Destination,
  services: Services,
) {
  if (!canSend(notes)) throw new Error("Finish reviewing your changes.");

  const parts = await Promise.all(
    notes.map(async (note, index) => {
      const { snapshot, screenshot } = note;
      const number = index + 1;

      const [saved, image] = await Promise.all([
        services.save(snapshot),
        screenshot.kind === "ready"
          ? services.upload({
              projectId: target.projectId,
              clientFile: new File(
                [Uint8Array.from(atob(screenshot.url.split(",")[1]), (c) => c.charCodeAt(0))],
                `customizer-${number}.png`,
                { type: "image/png" },
              ),
            })
          : null,
      ]);

      if (image && image.type !== "localImage") throw new Error("Screenshot upload failed.");

      return {
        comment: note.comment,
        selection: snapshot.selection,
        snapshot: saved,
        imagePath: image?.path ?? null,
      };
    }),
  );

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
