import {
  flattenPromptInputGroups,
  getRelativeHostPath,
  isAbsoluteHostPath,
  joinHostPath,
  type PromptInput,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type {
  CheckoutSetup,
  ThreadProvisionContext,
} from "./thread-startup-store.js";

interface InputReference {
  path: string;
  entryKind: "file" | "directory";
  sizeBytes?: number;
  hostId?: string;
}

function checkoutReferences(groups: PromptInput[][]): InputReference[] {
  const refs = new Map<string, InputReference>();

  for (const group of groups) {
    for (const input of group) {
      if (input.type === "localFile" || input.type === "localImage") {
        if (isAbsoluteHostPath(input.path))
          refs.set(input.path, {
            path: input.path,
            entryKind: "file",
            hostId: input.hostId,
            ...(input.type === "localFile" && input.sizeBytes !== undefined
              ? { sizeBytes: input.sizeBytes }
              : {}),
          });
      }

      if (input.type !== "text") continue;

      for (const { resource } of input.mentions) {
        if (resource.kind === "path" && resource.source === "workspace")
          refs.set(resource.path, {
            path: resource.path,
            entryKind: resource.entryKind,
          });
      }

      const text = input.text.trim();

      if (
        group.length === 1 &&
        input.mentions.length === 0 &&
        isAbsoluteHostPath(text) &&
        !/[\n\r\0]/u.test(text)
      )
        refs.set(text, { path: text, entryKind: "file" });
    }
  }

  return [...refs.values()];
}

function validRelativePath(path: string): boolean {
  return (
    !isAbsoluteHostPath(path) &&
    !/[:\0\r\n]/u.test(path) &&
    path
      .split(/[\\/]/u)
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

export function checkoutInputChecks(
  request: ThreadProvisionContext["request"],
  checkout: CheckoutSetup,
) {
  const refs = checkoutReferences(request.inputGroups ?? [request.input]);
  const mappings = new Map<string, string>();

  for (const { from, to } of checkout.inputMappings ?? []) {
    if (
      !refs.some((ref) => ref.path === from) ||
      mappings.has(from) ||
      !validRelativePath(to)
    )
      throw new ApiError(
        400,
        "invalid_request",
        "Choose a valid checkout-relative location for each missing input.",
      );
    mappings.set(from, to);
  }

  const missing = new Set<string>();

  const targets = refs.flatMap((ref) => {
    const relative =
      mappings.get(ref.path) ??
      (ref.hostId !== undefined && ref.hostId !== checkout.hostId
        ? null
        : isAbsoluteHostPath(ref.path)
          ? getRelativeHostPath({
              rootPath: checkout.path,
              candidatePath: ref.path,
            })
          : ref.path);

    if (!relative || !validRelativePath(relative)) {
      missing.add(ref.path);

      return [];
    }

    return [
      {
        from: ref.path,
        check: {
          path: relative,
          entryKind: ref.entryKind,
          ...(ref.sizeBytes === undefined ? {} : { sizeBytes: ref.sizeBytes }),
        },
      },
    ];
  });

  return { missing, targets };
}

export function mappedCheckoutPrompt(
  request: ThreadProvisionContext["request"],
) {
  const checkout = request.checkout;
  const mappings = checkout?.inputMappings;

  if (!checkout || !mappings?.length)
    return { input: request.input, inputGroups: request.inputGroups };

  const verified = new Map(
    mappings.map(({ from, to }) => {
      const absolute = joinHostPath({
        rootPath: checkout.path,
        relativePath: to,
      });

      if (!absolute)
        throw new ApiError(
          409,
          "invalid_request",
          "The checkout location is unavailable.",
        );

      return [from, absolute] as const;
    }),
  );

  const { hostId } = checkout;

  function mapBlock(input: PromptInput): PromptInput {
    if (input.type === "localFile" || input.type === "localImage") {
      const path = verified.get(input.path);

      if (path) return { ...input, path, hostId };
    }

    if (input.type === "text")
      return {
        ...input,
        mentions: input.mentions.map((mention) => {
          const { resource } = mention;

          if (resource.kind !== "path" || resource.source !== "workspace")
            return mention;
          const path = verified.get(resource.path);

          return path
            ? { ...mention, resource: { ...resource, path } }
            : mention;
        }),
      };

    return input;
  }

  const groups = (request.inputGroups ?? [request.input]).map((group) =>
    group.map(mapBlock),
  );

  groups.at(-1)?.push({
    type: "text",
    visibility: "agent-only",
    mentions: [],
    text:
      "\nThe user selected these verified checkout paths for the original inputs. Use only these replacements.\n" +
      JSON.stringify(Object.fromEntries(verified)),
  });

  return {
    input: flattenPromptInputGroups(groups),
    inputGroups: request.inputGroups ? groups : undefined,
  };
}
