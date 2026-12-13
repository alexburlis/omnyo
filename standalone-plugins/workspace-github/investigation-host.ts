import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExperimentalHostRpcHandlers } from "@omnyo/plugin-sdk";
import type {
  experimental_investigationHostContract as contract,
  ProtectedDirectoryKey,
} from "@omnyo/plugin-sdk/host";
import { applyInvestigationEdit } from "./investigation-command.js";
import {
  readInvestigationPatch,
  assertSafeChangedFiles,
  inspectEditSource,
  placeEditCheckout,
  prepareInvestigationHead,
} from "./git-auto-solve.js";

async function identity(path: string) {
  const e = await lstat(path, { bigint: true });

  if (!e.isDirectory() || e.uid !== BigInt(process.getuid!()) || (await realpath(path)) !== path)
    throw new Error("Private checkout changed.");

  return [e.dev, e.ino, e.birthtimeNs].join("-");
}

async function location(dataDir: string, key: ProtectedDirectoryKey) {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        key.hostId,
        key.workspaceId,
        key.projectId,
        key.assignmentId,
        key.generation,
        key.audience,
        key.operationId,
      ]),
    )
    .digest("hex");

  return join(await realpath(dataDir), "private-empty", digest, "checkout");
}

async function verifyParent(
  dataDir: string,
  input: { parent: { path: string; identity: string }; key: ProtectedDirectoryKey },
) {
  const root = await location(dataDir, input.key);

  if (
    root !== join(input.parent.path, "checkout") ||
    (await lstat(input.parent.path)).mode & 0o077 ||
    (await identity(input.parent.path)) !== input.parent.identity
  )
    throw new Error("Review the original private directory.");

  return root;
}

async function settle<T>(
  input: {
    head: string;
    executionConfinement: { operationId: string; head: string; kind: "approved-edit" };
  },
  stage: "checkout" | "edit",
  run: () => Promise<T>,
) {
  const scope = input.executionConfinement;

  if (scope.kind !== "approved-edit" || scope.head !== input.head)
    throw new Error("Review this checkout again.");
  const effectId = scope.operationId + "/" + stage;

  try {
    return { kind: "completed" as const, effectId, value: await run() };
  } catch {
    return { kind: "failed" as const, effectId };
  }
}

export const investigationHost: ExperimentalHostRpcHandlers<typeof contract> = {
  async readPrivatePatch({ key, patchDigest }, ctx) {
    ctx.signal.throwIfAborted();
    const parent = dirname(await location(ctx.experimental_paths.dataDir, key));
    const patch = await readInvestigationPatch(parent, patchDigest);
    ctx.signal.throwIfAborted();

    return patch;
  },
  async planPrivateEdit(input, ctx) {
    if (process.platform !== "darwin") throw new Error("Choose a supported Mac.");
    assertSafeChangedFiles([input.file]);
    await inspectEditSource(input.sourcePath, input.repository, input.head, ctx.signal);

    return {
      path: await location(ctx.experimental_paths.dataDir, input.key),
      identity: await identity(input.sourcePath),
    };
  },
  async preparePrivateEdit(input, ctx) {
    return settle(input, "checkout", async () => {
      const root = await verifyParent(ctx.experimental_paths.dataDir, input);
      await inspectEditSource(input.sourcePath, input.repository, input.head, ctx.signal);
      await placeEditCheckout(input.sourcePath, root, input.head, ctx.signal);
      const checkout = { path: root, identity: await identity(root) };
      await prepareInvestigationHead(
        { ...input, ...checkout, placementId: input.key.operationId, setup: [] },
        ctx.signal,
      );

      return checkout;
    });
  },
  async applyPrivateEdit(input, ctx) {
    return settle(input, "edit", async () => {
      const root = await verifyParent(ctx.experimental_paths.dataDir, input);
      const { head, repository, file, test, parent, sourcePath, deadline } = input;

      if (root !== input.checkout.path || (await identity(root)) !== input.checkout.identity)
        throw new Error("Checkout changed.");
      const operationId = input.key.operationId;

      return applyInvestigationEdit(
        {
          root,
          identity: input.checkout.identity,
          sourcePath,
          head,
          repository,
          files: [file],
          tests: [test],
          reads: [file],
          operationId,
          deadline,
          privateDirectory: parent.path,
          retain: parent.path,
          placementId: operationId,
        },
        [{ file, content: input.content }],
        async (policy) =>
          !ctx.signal.aborted &&
          Date.now() < deadline &&
          policy.operationId === operationId &&
          (await identity(root)) === input.checkout.identity,
        ctx.signal,
      );
    });
  },
};
