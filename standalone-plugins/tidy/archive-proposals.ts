import { createHash } from "node:crypto";
import type { PluginApi, PluginInteractionCancelReason } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  ARCHIVE_APPROVAL_RENDERER_ID,
  approvalReceiptTitle,
  approvalTitle,
  archiveResultSchema,
  type ArchiveResult,
} from "./archive-approval.ts";

export const PROPOSAL_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const KEY_PREFIX = "archive-proposal:";

const proposalSchema = z.object({
  sourceThreadId: z.string(),
  chats: z.array(z.object({ threadId: z.string(), title: z.string() })).min(1),
  createdAt: z.number(),
});

export type ArchiveProposal = z.infer<typeof proposalSchema>;

export type ProposalEntry =
  | { kind: "pending"; record: ArchiveProposal }
  | {
      kind: "pinned";
      record: ArchiveProposal;
      controller: AbortController;
      approving: boolean;
    }
  | { kind: "withdrawing"; record: ArchiveProposal; controller: AbortController }
  | { kind: "failed"; record: ArchiveProposal };

type ProposalUi = Pick<PluginApi["ui"], "requestInput">;

type ProposalKv = PluginApi["storage"]["kv"];

type ProposalLog = Pick<PluginApi["log"], "warn">;

const SETTLED_REASONS: ReadonlySet<PluginInteractionCancelReason> = new Set([
  "user",
  "request-aborted",
  "timeout",
  "thread-deleted",
]);

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function proposalKey(sourceThreadId: string, threadIds: readonly string[]): string {
  const digest = createHash("sha256")
    .update([...new Set(threadIds)].sort().join("|"))
    .digest("hex")
    .slice(0, 24);

  return `${KEY_PREFIX}${sourceThreadId}:${digest}`;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function createArchiveProposals(
  ui: ProposalUi,
  kv: ProposalKv,
  log: ProposalLog,
  now: () => number = Date.now,
) {
  const entries = new Map<string, ProposalEntry>();
  let disposed = false;

  const loaded = (async () => {
    for (const key of await kv.list(KEY_PREFIX)) {
      const record = proposalSchema.safeParse(await kv.get(key));

      if (record.success) entries.set(key, { kind: "pending", record: record.data });
      else await kv.delete(key);
    }
  })();

  loaded.catch((cause) =>
    log.warn(`Tidy couldn't read open archive approvals: ${errorText(cause)}`),
  );

  async function forget(key: string, record: ArchiveProposal): Promise<void> {
    const current = entries.get(key);

    if (current === undefined || current.record !== record) return;
    entries.delete(key);
    await kv.delete(key);
  }

  function describe(record: ArchiveProposal, result: ArchiveResult | null) {
    if (result === null) return { title: "Archive reviewed" };
    const titles = new Map(record.chats.map(({ threadId, title }) => [threadId, title]));

    const detail = result.failures
      .map(({ threadId, message }) => `- ${titles.get(threadId) ?? threadId}: ${message}`)
      .join("\n");

    return detail === ""
      ? { title: approvalReceiptTitle(result) }
      : { title: approvalReceiptTitle(result), detail };
  }

  async function ask(key: string, record: ArchiveProposal): Promise<void> {
    if (disposed) return;
    const current = entries.get(key);

    if (current === undefined || current.record !== record) return;

    if (current.kind === "pinned" || current.kind === "withdrawing") return;

    const remaining = record.createdAt + PROPOSAL_LIFETIME_MS - now();

    if (remaining <= 0) {
      await forget(key, record);

      return;
    }

    const controller = new AbortController();
    entries.set(key, { kind: "pinned", record, controller, approving: false });
    const title = approvalTitle(record.chats.length);
    let reason: PluginInteractionCancelReason | null = null;

    try {
      const result = await ui.requestInput(
        {
          threadId: record.sourceThreadId,
          rendererId: ARCHIVE_APPROVAL_RENDERER_ID,
          title,
          payload: { threadIds: record.chats.map(({ threadId }) => threadId) },
          timeoutMs: remaining,
          presentation: {
            label: { pending: title, completed: "Archive reviewed" },
            icon: { glyph: "Archive" },
          },
          describeSubmission: (value) => {
            const parsed = archiveResultSchema.safeParse(value);

            return describe(record, parsed.success ? parsed.data : null);
          },
        },
        { signal: controller.signal },
      );

      if (result.outcome === "cancelled") reason = result.reason;
    } catch (cause) {
      const active = entries.get(key);

      if (
        !disposed &&
        active !== undefined &&
        active.record === record &&
        active.kind === "pinned" &&
        active.controller === controller
      ) {
        entries.set(key, { kind: "failed", record });
      }

      log.warn(
        `Tidy couldn't pin the archive approval in chat ${record.sourceThreadId}: ${errorText(cause)}`,
      );

      return;
    }

    if (disposed) return;

    const after = entries.get(key);

    if (after === undefined || after.record !== record) return;

    if (reason === null || SETTLED_REASONS.has(reason)) {
      await forget(key, record);

      return;
    }

    if (reason === "thread-stopped") {
      if (after.kind === "pinned" && after.controller === controller) {
        entries.set(key, { kind: "pending", record });
        await ask(key, record);
      } else if (after.kind === "withdrawing") {
        await forget(key, record);
      }
    }
  }

  function launch(key: string, record: ArchiveProposal): void {
    void ask(key, record).catch((cause) =>
      log.warn(`Tidy archive approval failed: ${errorText(cause)}`),
    );
  }

  async function withdraw(key: string): Promise<void> {
    const entry = entries.get(key);

    if (entry === undefined) return;

    switch (entry.kind) {
      case "pinned":
        entries.set(key, {
          kind: "withdrawing",
          record: entry.record,
          controller: entry.controller,
        });
        entry.controller.abort();

        return;
      case "withdrawing":
        return;
      case "pending":
      case "failed":
        await forget(key, entry.record);

        return;
      default:
        assertNever(entry);
    }
  }

  return {
    async propose(
      sourceThreadId: string,
      chats: ArchiveProposal["chats"],
    ): Promise<"pinned" | "already-pinned"> {
      await loaded;

      if (disposed) return "pinned";

      const key = proposalKey(
        sourceThreadId,
        chats.map(({ threadId }) => threadId),
      );

      for (const [other, entry] of Array.from(entries)) {
        if (other !== key && entry.record.sourceThreadId === sourceThreadId) await withdraw(other);
      }

      const existing = entries.get(key);

      if (existing?.kind === "pinned") return "already-pinned";

      const record =
        existing !== undefined && (existing.kind === "pending" || existing.kind === "failed")
          ? existing.record
          : { sourceThreadId, chats, createdAt: now() };

      await kv.set(key, record);

      if (disposed) return "pinned";

      const current = entries.get(key);

      if (current?.kind === "pinned") return "already-pinned";

      entries.set(key, { kind: "pending", record });
      launch(key, record);

      return "pinned";
    },

    async reconcile(readyIds: ReadonlySet<string>): Promise<void> {
      await loaded;

      for (const [key, entry] of Array.from(entries)) {
        if (disposed) return;

        if (entries.get(key) !== entry) continue;

        switch (entry.kind) {
          case "withdrawing":
            break;
          case "pending":
            if (entry.record.createdAt + PROPOSAL_LIFETIME_MS <= now()) {
              await withdraw(key);
            } else if (!entry.record.chats.some(({ threadId }) => readyIds.has(threadId))) {
              await withdraw(key);
            } else {
              launch(key, entry.record);
            }

            break;
          case "pinned":
            if (entry.record.createdAt + PROPOSAL_LIFETIME_MS <= now()) {
              await withdraw(key);
            } else if (
              !entry.approving &&
              !entry.record.chats.some(({ threadId }) => readyIds.has(threadId))
            ) {
              await withdraw(key);
            }

            break;
          case "failed":
            if (entry.record.createdAt + PROPOSAL_LIFETIME_MS <= now()) {
              await withdraw(key);
            } else if (!entry.record.chats.some(({ threadId }) => readyIds.has(threadId))) {
              await withdraw(key);
            }

            break;
          default:
            assertNever(entry);
        }
      }
    },

    async withdrawSource(threadId: string): Promise<void> {
      await loaded;

      for (const [key, entry] of Array.from(entries)) {
        if (entry.record.sourceThreadId === threadId) await withdraw(key);
      }
    },

    approving(sourceThreadId: string, active = true): void {
      for (const [key, entry] of entries) {
        if (entry.kind === "pinned" && entry.record.sourceThreadId === sourceThreadId) {
          entries.set(key, { ...entry, approving: active });
        }
      }
    },

    dispose(): void {
      disposed = true;

      for (const entry of entries.values()) {
        switch (entry.kind) {
          case "pinned":
          case "withdrawing":
            entry.controller.abort();
            break;
          case "pending":
          case "failed":
            break;
          default:
            assertNever(entry);
        }
      }
    },
  };
}
