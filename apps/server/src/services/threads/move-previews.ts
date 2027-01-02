import { createHash } from "node:crypto";
import { fromMarkdown } from "mdast-util-from-markdown";
import { visit } from "unist-util-visit";
import { getLatestThreadSequence, getThread } from "@omnyo/db";
import type { Thread } from "@omnyo/domain";
import {
  localAssetPath,
  MAX_PREVIEW_BYTES,
  previewKind,
  threadPreviewFiles,
  visitLocalAssets,
} from "omnyo-plugin-inline-vis/portable";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import type { WorkSessionDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { requireConnectedHostSession } from "../lib/entity-lookup.js";
import { joinHostPathSegments } from "../lib/host-path.js";
import { idleConflict } from "./idle-move-state.js";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";
import { threadStorageDirectory } from "./thread-storage.js";
import { readSharedThreadConversationRows } from "./timeline.js";

const MAX_TRANSFER_BYTES = 50 * 1024 * 1024;

const MAX_TRANSFER_FILES = 512;

function markdownImages(markdown: string, file: string) {
  const tree = fromMarkdown(markdown);
  const definitions = new Map<string, string>();
  const paths = new Set<string>();
  visit(tree, "definition", (node) => {
    if (!definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
  });
  visit(tree, (node) => {
    if (node.type !== "image" && node.type !== "imageReference") return;

    const url =
      node.type === "image" ? node.url : definitions.get(node.identifier);

    const path = url && localAssetPath(url, file);

    if (path) paths.add(path);
  });

  return paths;
}

export async function stageThreadPreviews(
  deps: WorkSessionDeps,
  args: {
    thread: Thread;
    ownerUserId: string;
    origin: string;
    target: string;
    sequence: number;
    signal?: AbortSignal;
  },
) {
  const { thread, ownerUserId, sequence } = args;
  const files = new Set<string>();

  for (const row of readSharedThreadConversationRows(deps.db, thread, {
    completedTurnDisplay: "flat",
    includeClearedContextHistory: false,
    maxSeq: sequence,
  })) {
    if (row.role !== "assistant") continue;

    for (const file of threadPreviewFiles(row.text)) files.add(file);
  }

  if (!files.size) return;

  const signal = AbortSignal.any([
    AbortSignal.timeout(120_000),
    ...(args.signal ? [args.signal] : []),
  ]);

  function endpoint(hostId: string) {
    assertHostAllowsExecutionForUser(deps, {
      hostId,
      ownerUserId,
      ownerOnly: true,
    });
    const session = requireConnectedHostSession(deps, hostId, ownerUserId);

    return {
      rpc: {
        hostId,
        expectedSessionId: session.id,
        signal,
        timeoutMs: COMMAND_TIMEOUT_MS,
      },
      dataDir: session.dataDir,
      root: threadStorageDirectory(session.dataDir, thread.id),
    };
  }

  const source = endpoint(args.origin);
  const destination = endpoint(args.target);

  function verify() {
    signal.throwIfAborted();
    const current = getThread(deps.db, thread.id);

    if (
      current?.ownerUserId !== ownerUserId ||
      current.deletedAt !== null ||
      current.environmentId !== thread.environmentId ||
      getLatestThreadSequence(deps.db, { threadId: thread.id }) !== sequence ||
      deps.hub.getDaemonSessionIdForHost(args.origin) !==
        source.rpc.expectedSessionId ||
      deps.hub.getDaemonSessionIdForHost(args.target) !==
        destination.rpc.expectedSessionId
    )
      idleConflict(
        "The chat or its machines changed while transferring previews. Retry the move.",
      );
  }

  const staged = new Set<string>();
  let remaining = MAX_TRANSFER_BYTES;
  let reads = 0;

  async function read(file: string) {
    verify();

    if (++reads > MAX_TRANSFER_FILES)
      idleConflict("The chat has too many preview files to move together.");

    if (
      file
        .split("/")
        .some(
          (part) => !part || part.startsWith(".") || /[\\:\0]/.test(part),
        ) ||
      /^storage-retention\.json[ .]*$/i.test(file)
    )
      idleConflict(
        "A preview references a path that cannot move between machines.",
      );

    const result = await callHostOnlineRpc(deps, {
      ...source.rpc,
      command: {
        type: "host.read_file_relative",
        path: file,
        rootPath: source.root,
        followRootSymlink: false,
        dotfiles: "deny",
      },
    });

    const bytes = Buffer.from(result.content, result.contentEncoding);

    if (
      bytes.length !== result.sizeBytes ||
      createHash("sha256").update(bytes).digest("hex") !== result.sha256
    )
      idleConflict("A preview changed during transfer. Retry the move.");

    return { bytes, mimeType: result.mimeType ?? null };
  }

  async function write(file: string, { bytes }: { bytes: Buffer }) {
    if (staged.has(file)) return;
    verify();
    remaining -= bytes.length;

    if (remaining < 0)
      idleConflict("The chat’s preview files exceed the 50 MiB move limit.");

    if (!staged.size)
      await callHostOnlineRpc(deps, {
        ...destination.rpc,
        command: {
          type: "host.mkdir",
          path: destination.root,
          rootPath: destination.dataDir,
          recursive: true,
        },
      });
    verify();

    const result = await callHostOnlineRpc(deps, {
      ...destination.rpc,
      command: {
        type: "host.write_file",
        rootPath: destination.root,
        path: joinHostPathSegments(destination.root, file),
        content: bytes.toString("base64"),
        contentEncoding: "base64",
        createParents: true,
        expectedSha256: null,
        mode: 0o600,
      },
    });

    const digest = createHash("sha256").update(bytes).digest("hex");

    if (result.outcome === "conflict") {
      if (result.currentSha256 !== digest)
        idleConflict(
          `The destination already has a different preview file “${file}”. Resolve the conflict before moving.`,
        );
    } else if (result.sha256 !== digest || result.sizeBytes !== bytes.length)
      idleConflict("Could not verify the transferred preview. Retry the move.");
    staged.add(file);
  }

  async function readAsset(file: string) {
    try {
      return await read(file);
    } catch (error) {
      if (error instanceof ApiError && error.body.code === "ENOENT")
        return null;
      throw error;
    }
  }

  for (const file of files) {
    const doc = await readAsset(file);

    if (!doc)
      idleConflict(
        `Restore the missing preview “${file}” on the original machine before moving.`,
      );

    if (doc.bytes.length > MAX_PREVIEW_BYTES)
      idleConflict("A preview exceeds the 5 MiB file limit.");
    await write(file, doc);

    const content = doc.bytes.toString("utf8");

    if (previewKind(file) === "html") {
      await visitLocalAssets(content, file, readAsset, write);
    } else if (content.includes("![")) {
      for (const path of markdownImages(content, file)) {
        const asset = await readAsset(path);

        if (asset) await write(path, asset);
      }
    }
  }

  verify();

  return verify;
}
