import type { DiffFileEntry, SubmitRequest } from "@omnyo/server-contract";
import type { WorkspaceDiffTarget, GitCheckoutRef } from "@omnyo/domain";
import { holdWebInterfaceRefresh } from "@/lib/web-interface-refresh-blockers";
import { journalReviewedSubmission } from "@/lib/composer-submission-journal";
import { chunkPaths } from "@/hooks/queries/use-environment-diff-patches";
import { sdk } from "@/lib/sdk";
import { getHttpErrorCode } from "@/lib/http-error";
import {
  acknowledgeReview,
  readReview,
  reviewKey,
  reviewPatch,
  resolveAnchor,
  type ReviewBook,
  type ReviewNote,
  type ReviewTarget,
  type ReviewScope,
} from "./diff-review-drafts";

export function checkoutIdentity(
  checkout: GitCheckoutRef,
  target: WorkspaceDiffTarget,
  mergeBaseRef: string | null,
) {
  if (
    checkout.kind === "unknown" ||
    (checkout.kind === "unborn" ? !checkout.branchName : !checkout.headSha) ||
    ("mergeBaseBranch" in target && !mergeBaseRef)
  )
    return null;

  const branch =
    checkout.kind === "detached"
      ? "detached:" + checkout.headSha
      : "branch:" + checkout.branchName;

  const baseRef =
    target.type === "commit"
      ? target.sha + "^1"
      : target.type === "uncommitted"
        ? checkout.kind === "unborn"
          ? null
          : checkout.headSha
        : mergeBaseRef;

  return { branch, baseRef };
}

const unsaved = new Map<string, ReviewBook>();

let releaseUnsaved: (() => void) | undefined;

export function loadBook(scope: ReviewScope) {
  return unsaved.get(reviewKey(scope)) ?? readReview(scope);
}

export function saveBook(scope: ReviewScope, book: ReviewBook) {
  const key = reviewKey(scope);

  try {
    localStorage.setItem(key, JSON.stringify(book));
    unsaved.delete(key);

    if (!unsaved.size) {
      releaseUnsaved?.();
      releaseUnsaved = undefined;
    }

    window.dispatchEvent(
      new CustomEvent("omnyo:review-changed", { detail: key }),
    );

    return true;
  } catch {
    unsaved.set(key, book);
    releaseUnsaved ??= holdWebInterfaceRefresh();

    return false;
  }
}

export function hasUnsavedReview(scope: ReviewScope) {
  return unsaved.has(reviewKey(scope));
}

export async function fetchReviewPatch(
  scope: ReviewScope,
  entry: DiffFileEntry,
  baseRef: string | null,
  signal?: AbortSignal,
) {
  const result = await sdk.environments.diffPatch({
    environmentId: scope.environmentId,
    target: scope.target,
    paths: [entry.path],
    signal,
  });

  const patch =
    result.outcome === "available"
      ? result.patches.find((row) => row.path === entry.path)
      : null;

  if (!patch || patch.truncated)
    throw new Error("Load a complete text diff to review this note.");

  return reviewPatch(entry, patch.patch, baseRef);
}

async function verifySnapshot(
  scope: ReviewScope,
  notes: ReviewNote[],
  files: DiffFileEntry[],
) {
  const { environmentId, target } = scope;
  const paths = [...new Set(notes.map((note) => note.anchor.path))];

  const [checkout, pages] = await Promise.all([
    sdk.environments.status({
      environmentId,
      ...("mergeBaseBranch" in target
        ? { mergeBaseBranch: target.mergeBaseBranch }
        : {}),
    }),
    Promise.all(
      chunkPaths(paths).map((page) =>
        sdk.environments.diffPatch({ environmentId, target, paths: page }),
      ),
    ),
  ]);

  if (
    checkout.outcome !== "available" ||
    pages.some((page) => page.outcome !== "available")
  )
    throw new Error("The checkout is unavailable. Reopen the diff.");

  const identity = checkoutIdentity(
    checkout.workspace.checkout,
    target,
    checkout.workspace.mergeBase?.baseRef ?? null,
  );

  if (!identity || identity.branch !== scope.branch)
    throw new Error("The branch changed. Return to the reviewed branch.");

  const patches = pages.flatMap((page) =>
    page.outcome === "available" ? page.patches : [],
  );

  await Promise.all(
    paths.map(async (path) => {
      const file = files.find((f) => f.path === path);
      const raw = patches.find((p) => p.path === path);

      if (!file || !raw || raw.truncated)
        throw new Error("Load a complete text diff to review this note.");

      const patch = await reviewPatch(file, raw.patch, identity.baseRef);

      for (const note of notes.filter((n) => n.anchor.path === path)) {
        const current = resolveAnchor(note.anchor, patch).current;

        if (
          !current ||
          current.fingerprint !== note.anchor.fingerprint ||
          current.baseRef !== note.anchor.baseRef
        ) {
          throw new Error("The diff changed. Review these lines again.");
        }
      }
    }),
  );
}

const busy = new Set<string>();

export async function deliverReview(
  scope: ReviewScope,
  request: SubmitRequest,
  send?: {
    notes: ReviewNote[];
    target: ReviewTarget;
    files: DiffFileEntry[];
    stillCurrent: () => boolean;
  },
) {
  const key = reviewKey(scope);

  if (busy.has(key)) throw new Error("A receipt check is already in progress.");
  busy.add(key);
  const release = holdWebInterfaceRefresh();

  try {
    if (send) {
      await verifySnapshot(scope, send.notes, send.files);

      if (!send.stillCurrent())
        throw new Error("The comparison changed. Review your selection again.");
    }

    const current = loadBook(scope);

    if (hasUnsavedReview(scope))
      throw new Error("Save the drafts on this device before sending.");

    if (send) {
      if (
        current.pending &&
        current.pending.request.submissionId !== request.submissionId
      )
        throw new Error("Check the previous delivery first.");

      if (
        !current.pending &&
        send.notes.some(
          (n) =>
            !current.notes.some(
              (c) => c.id === n.id && c.revision === n.revision,
            ),
        )
      )
        throw new Error("A note changed. Review your selection again.");
    } else if (current.pending?.request.submissionId !== request.submissionId)
      throw new Error("This review is no longer pending.");

    const journal = journalReviewedSubmission(request, () => {
      if (current.pending || !send) return;

      const updated = current.notes.map(
        (n) => send.notes.find((note) => note.id === n.id) ?? n,
      );

      if (
        !saveBook(scope, {
          ...current,
          notes: updated,
          pending: { request, notes: send.notes, target: send.target },
        })
      )
        throw new Error("Couldn’t save delivery details. No message was sent.");
    });

    try {
      const receipt = await sdk.threads.submissions.submit(
        send ? request : { ...request, receiptOnly: true },
      );

      const latest = loadBook(scope);

      if (latest.pending?.request.submissionId === request.submissionId) {
        if (!saveBook(scope, acknowledgeReview(latest, receipt)))
          throw new Error("Receipt received. Retry saving locally.");
      }

      return receipt;
    } catch (error) {
      const code = getHttpErrorCode(error);

      if (
        send &&
        !current.pending &&
        (code === "review_audience_changed" ||
          code === "review_target_changed" ||
          code === "invalid_request")
      ) {
        const latest = loadBook(scope);

        if (latest.pending?.request.submissionId === request.submissionId)
          saveBook(scope, { ...latest, pending: null });
        throw new Error(
          "Delivery was rejected. Check the chat, sharing and app version before reviewing again.",
        );
      }

      throw error;
    } finally {
      journal.complete();
    }
  } finally {
    release();
    busy.delete(key);
  }
}
