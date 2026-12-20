import type { Config, SavedSnapshotRef, SnapshotPayload, Target } from "./contract";
import { canSend, editorImages, type Note, type DraftImage } from "./picker-state";
import { batchInput } from "./selection";

export type Destination = { config: Config; target: Target };

export function destination(config: Config | null, targets: Target[]): Destination | null {
  if (!config?.model || !config.providerId) return null;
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

function imageFile({ source }: DraftImage, number: number) {
  if (source instanceof File) return source;
  const bytes = Uint8Array.from(atob(source.split(",")[1]), (c) => c.charCodeAt(0));

  return new File([bytes], `customizer-${number}.png`, { type: "image/png" });
}

async function prepareChange(note: Note, number: number, projectId: string, services: Services) {
  const files = editorImages(note);

  const [[saved], images] = await Promise.all([
    Promise.allSettled([services.save(note.snapshot)]),
    Promise.allSettled(
      files.map(async (image) => {
        const uploaded = await services.upload({ projectId, clientFile: imageFile(image, number) });

        if (uploaded.type !== "localImage" || !uploaded.path)
          throw new Error("Screenshot upload failed.");

        return uploaded.path;
      }),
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
    mentions: note.mentions?.filter(({ resource }) => resource.kind !== "attachment"),
    anchors: (note.mentions ?? []).flatMap(({ start, end, resource }) => {
      if (resource.kind !== "attachment") return [];

      const index = files.findIndex(
        (file) => file.path === resource.path && file.alias === resource.label,
      );

      return index < 0 ? [] : [{ start, end, label: resource.label, path: imagePaths[index] }];
    }),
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

  return batchRequest({ target, config }, batchInput(parts));
}

export function batchRequest(
  { target, config }: Destination,
  input: ReturnType<typeof batchInput>,
) {
  return {
    projectId: target.projectId,
    providerId: config.providerId,
    model: config.model,
    reasoningLevel: config.reasoningLevel,
    serviceTier: config.serviceTier,
    environment: { type: "reuse" as const, environmentId: target.id },
    visibility: "visible" as const,
    input,
  };
}

export function sendFailureMessage(code: string | undefined): string {
  switch (code) {
    case "claude_profile_usage_unavailable":
      return "Account Pooler couldn’t check Claude usage. Try sending again or choose another provider.";
    case "claude_profile_routing_unavailable":
      return "Account Pooler couldn’t route this chat. Try sending again or choose another provider.";
    case "claude_profiles_exhausted":
      return "Claude accounts have reached their limits. Wait for a reset or choose another provider.";
    case "claude_profile_sign_in_required":
      return "Sign in to Claude in Account Pooler or choose another provider.";
    case "model_catalog_unavailable":
      return "Models are unavailable. Check the connection or choose another provider.";
    default:
      return "Couldn’t confirm that the chat started. Check your chats before sending again.";
  }
}
