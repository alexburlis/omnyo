import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const selectionMigration = `CREATE TABLE side_selections (
  operation_key TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, source_id TEXT NOT NULL, seq INTEGER NOT NULL,
  start_offset INTEGER NOT NULL, excerpt_length INTEGER NOT NULL, digest TEXT NOT NULL,
  question_digest TEXT, receipt TEXT
)`;

export const selectionSchema = z.strictObject({
  operationKey: z.string(),
  recipient: z.string(),
  destination: z.string(),
  excerpt: z.string(),
  status: z.enum(["preview", "pending", "complete"]),
  result: z.string().nullable(),
});

export type SelectionCore = import("@omnyo/plugin-sdk").PrivateSelectionCore;

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const unavailable = () =>
  new Error(
    "This private selection is unavailable. Check access and select the text again.",
  );

type Row = {
  workspace_id: string;
  source_id: string;
  seq: number;
  start_offset: number;
  excerpt_length: number;
  digest: string;
  question_digest: string | null;
  receipt: string | null;
};

export function selections(
  db: Database.Database,
  core: SelectionCore | undefined,
) {
  function verifiedSession(ctx: Caller, workspaceId?: string) {
    const user = ctx.experimental_callerUser;

    if (
      !user?.userId ||
      ctx.experimental_caller.kind !== "client" ||
      ctx.callerSurface !== "app" ||
      ctx.experimental_signal.aborted
    )
      throw unavailable();

    if (user.role !== "owner") return null;
    const session = ctx.experimental_humanActionContext;

    if (
      !session?.ownerInteractive ||
      !session.sessionId ||
      !(session.expiresAt > Date.now()) ||
      !("ownerKey" in session) ||
      typeof session.ownerKey !== "string" ||
      !session.ownerKey ||
      (workspaceId !== undefined && session.ownerKey !== workspaceId)
    )
      throw unavailable();

    return session.sessionId;
  }

  async function read(ctx: Caller, id: string, seq: number) {
    if (!core) throw unavailable();
    const session = verifiedSession(ctx);
    const source = await core.source(ctx, id, seq);

    if (
      !source.revision ||
      !source.workspaceId ||
      verifiedSession(ctx, source.workspaceId) !== session ||
      !source.projectId ||
      !source.assignmentId ||
      ctx.experimental_signal.aborted ||
      !source.audience ||
      !source.destination ||
      !source.recipient
    )
      throw unavailable();

    return source;
  }

  async function review(ctx: Caller, id: string, seq: number, excerpt: string) {
    const source = await read(ctx, id, seq);
    const start = source.text.indexOf(excerpt);

    if (
      start < 0 ||
      start !== source.text.lastIndexOf(excerpt) ||
      !excerpt.trim() ||
      excerpt.length > 16000
    )
      throw unavailable();
    const key = randomUUID();
    db.prepare(
      "INSERT INTO side_selections VALUES(?,?,?,?,?,?,?,NULL,NULL)",
    ).run(
      key,
      source.workspaceId,
      id,
      seq,
      start,
      excerpt.length,
      hash([ctx.experimental_callerUser?.userId, source, excerpt]),
    );

    return key;
  }

  async function resolve(ctx: Caller, operationKey: string, question?: string) {
    const row = db
      .prepare<[string], Row>(
        "SELECT * FROM side_selections WHERE operation_key=?",
      )
      .get(operationKey);

    if (!row || !core) throw unavailable();

    const session = verifiedSession(ctx, row.workspace_id);

    const current = async () => {
      if (verifiedSession(ctx, row.workspace_id) !== session)
        throw unavailable();

      const {
        source_id: sourceThreadId,
        seq: sourceSeqEnd,
        start_offset: start,
        excerpt_length: length,
      } = row;

      const source = await read(ctx, sourceThreadId, sourceSeqEnd);
      const excerpt = source.text.slice(start, start + length);

      if (
        verifiedSession(ctx, row.workspace_id) !== session ||
        source.workspaceId !== row.workspace_id ||
        hash([ctx.experimental_callerUser?.userId, source, excerpt]) !==
          row.digest
      )
        throw unavailable();

      const {
        projectId,
        workspaceId,
        assignmentId,
        roleRevision,
        revision,
        recipient,
        destination,
        audience,
        generation,
        grantRevision,
      } = source;

      return {
        sourceThreadId,
        sourceSeqEnd,
        projectId,
        workspaceId,
        assignmentId,
        roleRevision,
        revision,
        operationKey,
        audience,
        generation,
        grantRevision,
        recipient,
        destination,
        excerpt,
      };
    };

    const { recipient, destination, excerpt } = await current();
    const view = { operationKey, recipient, destination, excerpt };

    if (question === undefined && !row.question_digest)
      return { ...view, status: "preview" as const, result: null };

    if (question !== undefined) {
      if (
        !question.trim() ||
        !session ||
        verifiedSession(ctx, row.workspace_id) !== session
      )
        throw unavailable();

      if (row.question_digest && row.question_digest !== hash(question))
        throw unavailable();
    }

    let result = await core.lookup(ctx, operationKey);

    const verified = await current();

    if (question !== undefined) {
      const digest = hash(question);

      if (
        !db
          .prepare(
            "UPDATE side_selections SET question_digest=? WHERE operation_key=? AND (question_digest IS NULL OR question_digest=?)",
          )
          .run(digest, operationKey, digest).changes
      )
        throw unavailable();
    }

    if (result === "unknown")
      return { ...view, status: "pending" as const, result: null };

    if (result === "absent") {
      if (
        row.receipt ||
        question === undefined ||
        !session ||
        verifiedSession(ctx, row.workspace_id) !== session
      )
        throw unavailable();
      result = await core.submit(ctx, {
        ...verified,
        session: "isolated",
        question,
      });
      await current();
    }

    if (
      result.operationKey !== operationKey ||
      !result.requestId ||
      !db
        .prepare(
          "UPDATE side_selections SET receipt=? WHERE operation_key=? AND (receipt IS NULL OR receipt=?)",
        )
        .run(result.requestId, operationKey, result.requestId).changes
    )
      throw unavailable();

    return {
      ...view,
      status: result.status,
      result: result.status === "complete" ? result.result : null,
    };
  }

  return { review, resolve };
}
