import { z } from "zod";

export const ARCHIVE_APPROVAL_RENDERER_ID = "archive-approval";

export const MAX_APPROVAL_CHATS = 100;

export const chatIdSchema = z.string().regex(/^[\w-]{1,80}$/u);

export const approvalPayloadSchema = z.object({
  threadIds: z.array(chatIdSchema).min(1).max(MAX_APPROVAL_CHATS),
});

export const archiveResultSchema = z.object({
  archived: z.number().int().nonnegative(),
  failures: z.array(z.object({ threadId: z.string(), message: z.string() })),
});

export type ArchiveResult = z.infer<typeof archiveResultSchema>;

export type ApprovalChatState = "ready" | "not-ready" | "archived" | "failed" | "unavailable";

export interface ApprovalChat {
  threadId: string;
  title: string;
  basis: string | null;
  state: ApprovalChatState;
  detail: string | null;
}

export interface ApprovalReview {
  chats: ApprovalChat[];
}

export type ApprovalError = "load" | "uncertain";

export type ApprovalState =
  | { kind: "loading"; attempt: number; totals: ArchiveResult }
  | { kind: "reviewing"; review: ApprovalReview; totals: ArchiveResult }
  | { kind: "archiving"; review: ApprovalReview; totals: ArchiveResult }
  | { kind: "error"; error: ApprovalError; totals: ArchiveResult };

export type ApprovalEvent =
  | { type: "LOAD_OK"; attempt: number; review: ApprovalReview }
  | { type: "LOAD_ERR"; attempt: number }
  | { type: "APPROVE" }
  | {
      type: "ARCHIVE_OK";
      totals: ArchiveResult;
      selectedIds: readonly string[];
    }
  | {
      type: "ARCHIVE_PARTIAL";
      totals: ArchiveResult;
      selectedIds: readonly string[];
      failures: ArchiveResult["failures"];
    }
  | { type: "ARCHIVE_ERR" }
  | { type: "RETRY"; attempt: number };

export const INITIAL_APPROVAL_STATE: ApprovalState = {
  kind: "loading",
  attempt: 0,
  totals: { archived: 0, failures: [] },
};

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function applyArchiveOutcome(
  review: ApprovalReview,
  selectedIds: readonly string[],
  failures: ArchiveResult["failures"],
): ApprovalReview {
  const failed = new Map(failures.map(({ threadId, message }) => [threadId, message]));
  const selected = new Set(selectedIds);

  return {
    chats: review.chats.map((chat) => {
      if (!selected.has(chat.threadId)) return chat;
      const detail = failed.get(chat.threadId) ?? null;

      return {
        ...chat,
        basis: null,
        state: detail === null ? "archived" : "failed",
        detail,
      };
    }),
  };
}

export function transitionApproval(state: ApprovalState, event: ApprovalEvent): ApprovalState {
  switch (state.kind) {
    case "loading":
      switch (event.type) {
        case "LOAD_OK":
          return event.attempt === state.attempt
            ? { kind: "reviewing", review: event.review, totals: state.totals }
            : state;
        case "LOAD_ERR":
          return event.attempt === state.attempt
            ? { kind: "error", error: "load", totals: state.totals }
            : state;
        case "APPROVE":
        case "ARCHIVE_OK":
        case "ARCHIVE_PARTIAL":
        case "ARCHIVE_ERR":
        case "RETRY":
          return state;
        default:
          return assertNever(event);
      }

    case "reviewing":
      switch (event.type) {
        case "APPROVE":
          return { kind: "archiving", review: state.review, totals: state.totals };
        case "RETRY":
          return { kind: "loading", attempt: event.attempt, totals: state.totals };
        case "LOAD_OK":
        case "LOAD_ERR":
        case "ARCHIVE_OK":
        case "ARCHIVE_PARTIAL":
        case "ARCHIVE_ERR":
          return state;
        default:
          return assertNever(event);
      }

    case "archiving":
      switch (event.type) {
        case "ARCHIVE_OK":
          return {
            kind: "reviewing",
            review: applyArchiveOutcome(state.review, event.selectedIds, []),
            totals: event.totals,
          };
        case "ARCHIVE_PARTIAL":
          return {
            kind: "reviewing",
            review: applyArchiveOutcome(state.review, event.selectedIds, event.failures),
            totals: event.totals,
          };
        case "ARCHIVE_ERR":
          return { kind: "error", error: "uncertain", totals: state.totals };
        case "LOAD_OK":
        case "LOAD_ERR":
        case "APPROVE":
        case "RETRY":
          return state;
        default:
          return assertNever(event);
      }

    case "error":
      switch (event.type) {
        case "RETRY":
          return { kind: "loading", attempt: event.attempt, totals: state.totals };
        case "LOAD_OK":
        case "LOAD_ERR":
        case "APPROVE":
        case "ARCHIVE_OK":
        case "ARCHIVE_PARTIAL":
        case "ARCHIVE_ERR":
          return state;
        default:
          return assertNever(event);
      }

    default:
      return assertNever(state);
  }
}

export function chatCount(count: number): string {
  return `${count} ${count === 1 ? "chat" : "chats"}`;
}

export function approvalTitle(count: number): string {
  return `Archive ${count} ready ${count === 1 ? "chat" : "chats"}`;
}

export function approvalReceiptTitle(result: ArchiveResult): string {
  const attempted = result.archived + result.failures.length;

  if (result.archived === 0)
    return result.failures.length === 0 ? "Already archived" : "No chats archived";

  return result.failures.length === 0
    ? `Archived ${chatCount(result.archived)}`
    : `Archived ${result.archived} of ${attempted} chats`;
}

export function legacyProposalText(count: number): string {
  return `Archive proposal for ${chatCount(count)}`;
}

export function cleanOverviewText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;

  const cleaned = value
    .replace(/\s*\(reported by the agent\)\s*$/iu, "")
    .replace(/\s+/gu, " ")
    .trim();

  return cleaned === "" ? null : cleaned;
}

export function distinctOverviewReason(
  summary: string | null,
  reason: string | null,
): string | null {
  if (reason === null) return null;

  if (summary === null) return reason;

  const normalize = (text: string) =>
    text
      .replace(/[.!?]+$/u, "")
      .trim()
      .toLowerCase();

  return normalize(summary) === normalize(reason) ? null : reason;
}
