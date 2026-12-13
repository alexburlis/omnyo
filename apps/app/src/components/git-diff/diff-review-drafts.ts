import type { SelectedLineRange, SelectionSide } from "@pierre/diffs";
import type { WorkspaceDiffTarget } from "@omnyo/domain";
import { z } from "zod";
import {
  SUBMISSION_CONTRACT_VERSION,
  submissionReceiptSchema,
  submitRequestSchema,
  type DiffFileEntry,
  type SubmissionContract,
  type SubmissionReceipt,
  type SubmitRequest,
} from "@omnyo/server-contract";
import { createSubmissionId } from "@/lib/send-outbox/send-outbox-entry";
import { collectDiffPatchLines } from "./git-diff-patch-text";
import { normalizeParsedDiffFile, parseGitDiffFiles } from "./git-diff-parsing";

export interface ReviewScope {
  storeId: string;
  reviewer: NonNullable<SubmissionContract["reviewer"]>;
  projectId: string;
  environmentId: string;
  hostId: string;
  repository: string;
  branch: string;
  target: WorkspaceDiffTarget;
}

export function reviewKey(s: ReviewScope) {
  const { authorId, relayUserId, membershipGeneration } = s.reviewer;

  return (
    "omnyo.diff-review.v1." +
    JSON.stringify([
      s.storeId,
      authorId,
      relayUserId,
      membershipGeneration,
      s.projectId,
      s.environmentId,
      s.hostId,
      s.repository,
      s.branch,
      s.target.type,
      s.target.type === "commit"
        ? s.target.sha
        : s.target.type === "uncommitted"
          ? null
          : s.target.mergeBaseBranch,
    ])
  );
}

const anchorSchema = z
  .object({
    previousPath: z.string(),
    path: z.string(),
    baseRef: z.string().nullable(),
    previousObject: z.string().nullable(),
    newObject: z.string().nullable(),
    fingerprint: z.string(),
    side: z.enum(["deletions", "additions"]),
    start: z.number().int().positive(),
    end: z.number().int().positive(),
    before: z.string().nullable(),
    lines: z.array(z.string()).min(1),
    after: z.string().nullable(),
  })
  .strict();

export type ReviewAnchor = z.infer<typeof anchorSchema>;

const noteSchema = z
  .object({
    id: z.string(),
    authorId: z.string(),
    revision: z.number().int().positive(),
    text: z.string(),
    anchor: anchorSchema,
  })
  .strict();

export type ReviewNote = z.infer<typeof noteSchema>;

const sentSchema = noteSchema.extend({
  receipt: submissionReceiptSchema,
  resolved: z.boolean(),
});

const reviewTargetSchema = z
  .object({
    threadId: z.string(),
    title: z.string(),
    providerId: z.string(),
    audience: z.string(),
    grantIds: z.array(z.string()),
  })
  .strict();

export type ReviewTarget = z.infer<typeof reviewTargetSchema>;

const batchSchema = z
  .object({
    request: submitRequestSchema,
    notes: z.array(noteSchema).min(1),
    target: reviewTargetSchema,
  })
  .strict();

export type ReviewBatch = z.infer<typeof batchSchema>;

const bookSchema = z
  .object({
    notes: z.array(noteSchema),
    sent: z.array(sentSchema),
    pending: batchSchema.nullable(),
  })
  .strict();

export type ReviewBook = z.infer<typeof bookSchema>;

export function readReview(scope: ReviewScope): ReviewBook {
  const raw = localStorage.getItem(reviewKey(scope));

  if (raw === null) return { notes: [], sent: [], pending: null };
  const book = bookSchema.parse(JSON.parse(raw));
  const pending = book.pending?.request;

  if (
    [...book.notes, ...book.sent, ...(book.pending?.notes ?? [])].some(
      (n) => n.authorId !== scope.reviewer.authorId,
    ) ||
    (pending &&
      (!book.pending ||
        pending.storeId !== scope.storeId ||
        pending.action.kind !== "thread-message" ||
        pending.action.diffReview?.authorId !== scope.reviewer.authorId ||
        pending.action.diffReview.environmentId !== scope.environmentId ||
        pending.action.diffReview.hostId !== scope.hostId ||
        pending.action.diffReview.repository !== scope.repository ||
        pending.action.diffReview.projectId !== scope.projectId ||
        pending.action.diffReview.relayUserId !== scope.reviewer.relayUserId ||
        pending.action.diffReview.membershipGeneration !==
          scope.reviewer.membershipGeneration ||
        pending.action.threadId !== book.pending.target.threadId ||
        pending.action.diffReview.providerId !==
          book.pending.target.providerId ||
        pending.action.message.input.length !== 1 ||
        pending.action.message.input[0]?.type !== "text" ||
        pending.action.message.input[0].text !==
          reviewText(book.pending.notes)))
  ) {
    throw new Error(
      "The saved review belongs to a different account or checkout.",
    );
  }

  return book;
}

type Row = { number: number; hunk: number; text: string };

export interface ReviewPatch {
  file: Pick<
    ReviewAnchor,
    | "previousPath"
    | "path"
    | "baseRef"
    | "previousObject"
    | "newObject"
    | "fingerprint"
  >;
  additions: Row[];
  deletions: Row[];
}

async function digest(text: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );

  return Array.from(new Uint8Array(hash), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}

export async function reviewPatch(
  entry: DiffFileEntry,
  patch: string,
  baseRef: string | null,
): Promise<ReviewPatch> {
  const parsed = parseGitDiffFiles(patch);

  if (
    entry.binary ||
    entry.loadMode === "too_large" ||
    parsed.length !== 1 ||
    !parsed[0]?.hunks.length
  ) {
    throw new Error("Load a complete text diff to add a line note.");
  }

  const file = normalizeParsedDiffFile(parsed[0]);
  const previousPath = entry.previousPath ?? entry.path;

  if (
    file.name !== entry.path ||
    (file.prevName && file.prevName !== previousPath)
  ) {
    throw new Error("The file changed. Reload its diff.");
  }

  const additions: Row[] = [];
  const deletions: Row[] = [];

  for (const {
    oldLineNumber,
    newLineNumber,
    hunkIndex,
    text,
  } of collectDiffPatchLines(file)) {
    if (oldLineNumber !== null)
      deletions.push({ number: oldLineNumber, hunk: hunkIndex, text });

    if (newLineNumber !== null)
      additions.push({ number: newLineNumber, hunk: hunkIndex, text });
  }

  return {
    file: {
      previousPath,
      path: entry.path,
      baseRef,
      previousObject: file.prevObjectId ?? null,
      newObject: file.newObjectId ?? null,
      fingerprint: await digest(patch),
    },
    additions,
    deletions,
  };
}

function anchorAt(
  patch: ReviewPatch,
  side: SelectionSide,
  index: number,
  size: number,
): ReviewAnchor | null {
  const rows = patch[side];
  const first = rows[index];
  const last = rows[index + size - 1];

  if (
    !first ||
    !last ||
    size < 1 ||
    first.hunk !== last.hunk ||
    last.number !== first.number + size - 1
  )
    return null;

  const before = rows[index - 1],
    after = rows[index + size];

  return {
    ...patch.file,
    side,
    start: first.number,
    end: last.number,
    before: before?.hunk === first.hunk ? before.text : null,
    lines: rows.slice(index, index + size).map((r) => r.text),
    after: after?.hunk === first.hunk ? after.text : null,
  };
}

export function anchorRange(patch: ReviewPatch, range: SelectedLineRange) {
  const side = range.side ?? range.endSide ?? "additions";
  const start = Math.min(range.start, range.end);
  const index = patch[side].findIndex((row) => row.number === start);

  const result = anchorAt(
    patch,
    side,
    index,
    Math.abs(range.end - range.start) + 1,
  );

  if (!result || (range.endSide && range.endSide !== side)) {
    throw new Error(
      "Select consecutive lines on one side of a loaded text hunk.",
    );
  }

  return result;
}

export function resolveAnchor(
  anchor: ReviewAnchor,
  patch: ReviewPatch | undefined,
) {
  const candidates: ReviewAnchor[] = [];

  if (
    !patch ||
    anchor.path !== patch.file.path ||
    anchor.previousPath !== patch.file.previousPath
  )
    return { current: null, candidates };
  const rows = patch[anchor.side];

  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.text !== anchor.lines[0]) continue;
    const candidate = anchorAt(patch, anchor.side, i, anchor.lines.length);

    if (
      !candidate ||
      !candidate.lines.every((text, index) => text === anchor.lines[index])
    )
      continue;
    candidates.push(candidate);

    if (
      candidate.fingerprint === anchor.fingerprint &&
      candidate.start === anchor.start
    ) {
      return { current: candidate, candidates: [] };
    }
  }

  const matches = candidates.filter(
    (c) => c.before === anchor.before && c.after === anchor.after,
  );

  return {
    current: matches.length === 1 ? (matches[0] ?? null) : null,
    candidates,
  };
}

export function anchorLabel(a: ReviewAnchor) {
  const side = a.side === "deletions" ? "old" : "new";

  const file =
    a.path === a.previousPath ? a.path : a.previousPath + " → " + a.path;

  return (
    file + " · " + side + " " + a.start + (a.end === a.start ? "" : "–" + a.end)
  );
}

export function noteOrder(a: ReviewNote, b: ReviewNote) {
  return (
    a.anchor.path.localeCompare(b.anchor.path) ||
    a.anchor.start - b.anchor.start ||
    a.anchor.side.localeCompare(b.anchor.side) ||
    a.id.localeCompare(b.id)
  );
}

export function reviewText(notes: ReviewNote[]) {
  return notes
    .map((n) =>
      [
        anchorLabel(n.anchor),
        ...n.anchor.lines.map((line) => "> " + line),
        n.text,
      ].join("\n"),
    )
    .join("\n\n");
}

export async function prepareReview(
  scope: ReviewScope,
  target: ReviewTarget,
  notes: ReviewNote[],
): Promise<SubmitRequest> {
  if (
    !notes.length ||
    notes.some((n) => n.authorId !== scope.reviewer.authorId || !n.text.trim())
  )
    throw new Error("Select at least one complete note.");
  const sorted = [...notes].sort(noteOrder);

  return {
    storeId: scope.storeId,
    submissionId: createSubmissionId(),
    version: SUBMISSION_CONTRACT_VERSION,
    action: {
      kind: "thread-message",
      threadId: target.threadId,
      message: {
        input: [{ type: "text", text: reviewText(sorted), mentions: [] }],
      },
      diffReview: {
        ...scope.reviewer,
        projectId: scope.projectId,
        environmentId: scope.environmentId,
        hostId: scope.hostId,
        repository: scope.repository,
        providerId: target.providerId,
        grantIds: [...target.grantIds].sort(),
        notes: await Promise.all(
          sorted.map(async (n) => ({
            id: n.id,
            revision: n.revision,
            anchorDigest: await digest(JSON.stringify(n.anchor)),
          })),
        ),
      },
    },
    attachments: [],
  };
}

export function acknowledgeReview(
  book: ReviewBook,
  receipt: SubmissionReceipt,
): ReviewBook {
  const pending = book.pending?.request;
  const action = pending?.action;

  if (
    !pending ||
    action?.kind !== "thread-message" ||
    !action.diffReview ||
    receipt.action !== "thread-message" ||
    receipt.threadId !== action.threadId ||
    receipt.submissionId !== pending.submissionId ||
    receipt.storeId !== pending.storeId ||
    !receipt.queuedMessageId
  )
    throw new Error("Check the original chat for a matching receipt.");

  const accepted = new Map(
    action.diffReview.notes.map((n) => [n.id, n.revision]),
  );

  const unchanged = (note: ReviewNote) =>
    accepted.get(note.id) === note.revision;

  return {
    notes: book.notes.filter((n) => !unchanged(n)),
    sent: [
      ...book.sent,
      ...book.notes
        .filter(unchanged)
        .map((n) => ({ ...n, receipt, resolved: false })),
    ],
    pending: null,
  };
}
