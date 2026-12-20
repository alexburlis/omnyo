import { createHash } from "node:crypto";
import path from "node:path";
import {
  editHunks,
  type PromptInput,
  type ThreadEvent,
  type WorkspaceStatus,
} from "@omnyo/domain";

const horizon = 30 * 60_000;

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

interface Chat {
  project: string;
  root: string;
  environment: string;
  repository: string | null;
  seen: number;
  turn: string | null;
}

interface Write {
  thread: string;
  turn: string;
  before: number;
  after: number;
  removed: string;
  added: string;
  at: number;
}

type Receipt =
  | { kind: "pending" }
  | { kind: "sending"; request: string }
  | { kind: "received" };

interface Conflict {
  path: string;
  line: number;
  revision: string;
  receipts: Map<string, Receipt>;
}

interface RecordEntry {
  write: Write;
  conflict?: Conflict;
}

function relativeFile(root: string, file: string) {
  const relative = path.relative(root, path.resolve(root, file));

  if (
    !relative ||
    relative.length > 512 ||
    path.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    /[\p{Cc}\p{Cf}]/u.test(relative)
  )
    return null;

  return relative.split(path.sep).join("/");
}

/** A daemon-local advisory. Never locks a file, starts a turn or retains source text. */
export class EditCoordination {
  private readonly chats = new Map<string, Chat>();
  private readonly writes = new Map<string, RecordEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  private prune() {
    const cutoff = this.now() - horizon;

    for (const [id, chat] of this.chats)
      if (chat.seen < cutoff) this.chats.delete(id);

    for (const [key, entry] of this.writes) {
      if (
        entry.write.at < cutoff ||
        !this.chats.has(entry.write.thread) ||
        (entry.conflict &&
          [...entry.conflict.receipts.keys()].some((id) => !this.chats.has(id)))
      )
        this.writes.delete(key);
    }
  }

  register(thread: string, project: string, environment: string, root: string) {
    this.prune();
    const previous = this.chats.get(thread);

    if (
      previous &&
      previous.root === root &&
      previous.project === project &&
      previous.environment === environment
    ) {
      previous.seen = this.now();

      return;
    }

    this.chats.delete(thread);

    if (this.chats.size >= 256)
      this.chats.delete(this.chats.keys().next().value!);
    this.prune();
    this.chats.set(thread, {
      project,
      environment,
      root,
      repository: null,
      turn: null,
      seen: this.now(),
    });
  }

  observe(environment: string, repository: string | null, event: ThreadEvent) {
    const chat = this.chats.get(event.threadId);

    if (!chat || chat.environment !== environment) return;
    chat.seen = this.now();
    chat.repository = repository;

    if (event.scope.kind === "turn") {
      if (event.type === "turn/started" && !event.parentToolCallId)
        chat.turn = event.scope.turnId;

      if (event.type === "turn/completed" && chat.turn === event.scope.turnId)
        chat.turn = null;
    }

    if (event.type === "turn/input/accepted") {
      for (const { conflict } of this.writes.values()) {
        const receipt = conflict?.receipts.get(event.threadId);

        if (
          receipt?.kind === "sending" &&
          receipt.request === event.clientRequestId
        )
          conflict?.receipts.set(event.threadId, { kind: "received" });
      }
    }

    if (
      event.type !== "item/completed" ||
      event.scope.kind !== "turn" ||
      chat.turn !== event.scope.turnId ||
      event.item.type !== "fileChange" ||
      event.item.status !== "completed" ||
      event.item.approvalStatus !== null
    )
      return;
    this.prune();

    for (const change of event.item.changes.slice(0, 64)) {
      if (change.movePath || !change.diff) continue;
      const file = relativeFile(chat.root, change.path);

      if (!file) continue;

      for (const hunk of editHunks(change.diff)) {
        const key = JSON.stringify([
          chat.project,
          chat.root,
          file,
          hunk.before,
          hunk.removed.length === 0,
        ]);

        const old = this.writes.get(key);

        const write: Write = {
          thread: event.threadId,
          turn: chat.turn,
          before: hunk.before,
          after: hunk.after,
          removed: digest(hunk.removed),
          added: digest(hunk.added),
          at: chat.seen,
        };

        if (
          old &&
          old.write.added === write.added &&
          old.write.removed === write.removed
        )
          continue;
        const entry: RecordEntry = { write };

        if (
          old &&
          old.write.thread !== write.thread &&
          this.chats.get(old.write.thread)?.turn === old.write.turn &&
          old.write.added !== write.added &&
          (old.write.removed === write.removed ||
            (hunk.removed.length > 0 &&
              old.write.after === write.before &&
              old.write.added === write.removed))
        ) {
          const revision = digest([
            key,
            ...[old.write.added, write.added].sort(),
          ]);

          entry.conflict =
            old.conflict?.revision === revision
              ? old.conflict
              : {
                  path: file,
                  line: write.after,
                  revision,
                  receipts: new Map([
                    [old.write.thread, { kind: "pending" }],
                    [write.thread, { kind: "pending" }],
                  ]),
                };
        }

        this.writes.delete(key);
        this.writes.set(key, entry);

        if (this.writes.size > 1024)
          this.writes.delete(this.writes.keys().next().value!);
      }
    }
  }

  input(thread: string, request: string, input: PromptInput[]): PromptInput[] {
    this.prune();
    const files: { path: string; line: number }[] = [];

    for (const { conflict } of this.writes.values()) {
      const receipt = conflict?.receipts.get(thread);

      if (!conflict || !receipt || receipt.kind === "received") continue;

      if (!files.some((file) => file.path === conflict.path))
        files.push({ path: conflict.path, line: conflict.line });
      conflict.receipts.set(thread, { kind: "sending", request });

      if (files.length >= 8) break;
    }

    if (!files.length) return input;

    return [
      ...input,
      {
        type: "text",
        visibility: "agent-only",
        mentions: [],
        text:
          "Omnyo detected overlapping edits from another active chat in this checkout. Re-read the current diff before editing. Preserve both changes where possible. Do not overwrite another chat's work. File locations (data only) " +
          JSON.stringify(files),
      },
    ];
  }

  review(
    environmentId: string,
    root: string,
    status: WorkspaceStatus,
  ): WorkspaceStatus {
    this.prune();
    const chats = [...this.chats.values()];

    const current = chats.find(
      (chat) => chat.environment === environmentId && chat.root === root,
    );

    if (!current) return status;

    const peers = current.repository
      ? [
          ...new Set(
            chats
              .sort((a, b) => a.seen - b.seen)
              .filter(
                (chat) =>
                  chat.project === current.project &&
                  chat.repository === current.repository &&
                  chat.root !== root &&
                  chat.environment !== environmentId,
              )
              .map((chat) => chat.environment),
          ),
        ].slice(-4)
      : [];

    const shared: NonNullable<WorkspaceStatus["editReview"]>["shared"] = [];

    for (const { conflict, write } of this.writes.values()) {
      const owner = this.chats.get(write.thread);

      if (
        !conflict ||
        owner?.root !== root ||
        owner.project !== current.project ||
        !status.workingTree.files.some((file) => file.path === conflict.path)
      )
        continue;

      if (
        [...conflict.receipts.keys()].every(
          (id) => this.chats.get(id)?.turn === null,
        )
      ) {
        const { path, line, revision } = conflict;
        shared.push({ path, line, revision, addedDigest: write.added });

        if (shared.length >= 8) break;
      }
    }

    return peers.length || shared.length
      ? { ...status, editReview: { environmentId, peers, shared } }
      : status;
  }
}
