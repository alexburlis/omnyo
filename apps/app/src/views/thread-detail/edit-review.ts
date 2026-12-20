import { competingEdits, editHunks, type WorkspaceStatus } from "@omnyo/domain";
import { sdk } from "@/lib/sdk";

export interface EditWarning {
  path: string;
  line: number;
  revision: string;
  comparison: { base: string; local: string; peer?: string };
}

type Review = (signal: AbortSignal) => Promise<EditWarning[]>;

async function revision(parts: unknown[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const hash = await crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

export function editReview(status: WorkspaceStatus): Review | undefined {
  const hints = status.editReview;

  if (!hints) return undefined;
  const head = "headSha" in status.checkout ? status.checkout.headSha : null;

  const changed = new Set(
    [...status.workingTree.files, ...(status.mergeBase?.files ?? [])].map(
      (file) => file.path,
    ),
  );

  async function compare(
    peer: string,
    signal: AbortSignal,
  ): Promise<EditWarning | null> {
    if (!head || !hints || !changed.size) return null;

    const files = await sdk.environments.diffFiles({
      environmentId: peer,
      target: "all",
      mergeBaseBranch: head,
      signal,
    });

    if (files.outcome !== "available" || !files.mergeBaseRef) return null;

    const paths = files.files
      .filter(
        (file) =>
          !file.binary &&
          !file.previousPath &&
          file.loadMode !== "too_large" &&
          changed.has(file.path),
      )
      .slice(0, 12)
      .map((file) => file.path);

    if (!paths.length) return null;

    const target = {
      type: "all",
      mergeBaseBranch: files.mergeBaseRef,
    } as const;

    const [left, right] = await Promise.all(
      [hints.environmentId, peer].map((environmentId) =>
        sdk.environments.diffPatch({ environmentId, target, paths, signal }),
      ),
    );

    if (left.outcome !== "available" || right.outcome !== "available")
      return null;

    for (const local of left.patches) {
      const remote = right.patches.find((file) => file.path === local.path);

      if (local.truncated || !remote || remote.truncated) continue;
      const incoming = editHunks(remote.patch);

      for (const ours of editHunks(local.patch)) {
        const theirs = incoming.find((hunk) => competingEdits(ours, hunk));

        if (!theirs) continue;

        return {
          path: local.path,
          line: ours.after,
          revision: await revision([
            hints.environmentId,
            peer,
            local.path,
            ours.before,
            ours.removed,
            ours.added,
            theirs.removed,
            theirs.added,
          ]),
          comparison: {
            base: ours.removed.join("\n"),
            local: ours.added.join("\n"),
            peer: theirs.added.join("\n"),
          },
        };
      }
    }

    return null;
  }

  async function verifyShared(
    signal: AbortSignal,
  ): Promise<EditWarning | null> {
    if (!hints?.shared.length) return null;

    const result = await sdk.environments.diffPatch({
      environmentId: hints.environmentId,
      target: { type: "uncommitted" },
      paths: [...new Set(hints.shared.map((h) => h.path))],
      signal,
    });

    if (result.outcome !== "available") return null;

    for (const hint of hints.shared) {
      const current = result.patches.find((p) => p.path === hint.path);

      if (!current || current.truncated) continue;

      for (const hunk of editHunks(current.patch)) {
        if (
          hunk.after !== hint.line ||
          (await revision(hunk.added)) !== hint.addedDigest
        )
          continue;

        return {
          path: hint.path,
          line: hint.line,
          revision: hint.revision,
          comparison: {
            base: hunk.removed.join("\n"),
            local: hunk.added.join("\n"),
          },
        };
      }
    }

    return null;
  }

  return async (signal) => {
    const reviews = await Promise.allSettled([
      verifyShared(signal),
      ...hints.peers.map((peer) => compare(peer, signal)),
    ]);

    const warnings: EditWarning[] = [];

    for (const result of reviews) {
      if (result.status === "fulfilled" && result.value)
        warnings.push(result.value);
      else if (result.status === "rejected" && !signal.aborted)
        console.warn("Could not compare a recent worktree");
    }

    return warnings;
  };
}
