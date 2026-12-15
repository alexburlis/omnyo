import type {
  BotSourceDirectory,
  TeamBotOwner,
  TeamBotRequest,
  TeamQuestionSlot,
  TeamSlotOwner,
} from "@omnyo/plugin-sdk";
import { isDeepStrictEqual } from "node:util";
import {
  claimAutomationScheduledRun,
  closeAutomationRun,
  createAutomation,
  reviewedAction,
  type Db,
} from "./data.js";
import { scheduleDigest } from "./bot-schedule-delivery.js";
import { createAccessStore } from "./bot-access-store.js";
import { createAutomationId } from "./ids.js";
import { validateOnceDefinition } from "./schedule-helpers.js";

export const teamSlotMigration = `
CREATE TABLE bot_team_slots (
 request TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES bot_team_scopes(grant_id),
 question TEXT NOT NULL, message_id TEXT NOT NULL, run_at INTEGER NOT NULL,
 state TEXT NOT NULL, approval TEXT UNIQUE, permission TEXT UNIQUE REFERENCES bot_grants(id), job TEXT UNIQUE, run TEXT UNIQUE
);
CREATE INDEX bot_team_slots_grant ON bot_team_slots(grant_id, state);`;

type Grant = TeamBotRequest["grant"];

type Record = {
  request: string;
  grant_id: string;
  question: string;
  message_id: string;
  run_at: number;
  state: TeamQuestionSlot["status"];
  approval: string | null;
  permission: string | null;
  job: string | null;
  run: string | null;
};

const projection = (slot: Record): TeamQuestionSlot => ({
  requestId: slot.request,
  messageId: slot.message_id,
  question: slot.question,
  runAt: slot.run_at,
  status: slot.state,
});

function hold(): never {
  throw new Error(
    "Review the current room question, grant and scheduling limit.",
  );
}

function approval(grant: Grant, slot: Record) {
  return (
    "room:" +
    scheduleDigest([
      grant.id,
      grant.revision,
      grant.memberId,
      grant.membershipGeneration,
      grant.room,
      grant.assignment,
      slot.request,
      slot.question,
      slot.message_id,
      slot.run_at,
    ])
  );
}

export function teamSlots(
  db: Db,
  owner: Pick<TeamBotOwner, "grants" | "candidates" | "runs">,
  directory: Pick<BotSourceDirectory, "activeGrantSession">,
): TeamSlotOwner {
  let dispatch: Parameters<TeamSlotOwner["bind"]>[0] | undefined;
  const access = createAccessStore(db);
  const active = new Set<string>();

  const byKey = db.prepare<[string], Record>(
    "SELECT * FROM bot_team_slots WHERE request=?",
  );

  function eligible(g: Grant) {
    if (
      !g.room ||
      !g.operations.includes("schedule") ||
      !g.operations.includes("ask") ||
      !g.operations.includes("read") ||
      !owner.grants.current(g)
    )
      return;

    return owner
      .candidates(g.assignment.workspaceId)
      .find(
        (c) =>
          c.assignment.assignmentId === g.assignment.assignmentId &&
          c.assignment.roleRevision === g.assignment.roleRevision &&
          c.assignment.assignmentRevision === g.assignment.assignmentRevision &&
          c.assignment.generation === g.assignment.generation &&
          c.backgroundLimit === 2,
      );
  }

  function permission(g: Grant, request: string) {
    const row = byKey.get(request);

    if (
      !row?.permission ||
      row.state !== "running" ||
      row.grant_id !== g.id ||
      !row.job ||
      !row.run ||
      row.run_at > Date.now() ||
      row.approval !== approval(g, row) ||
      row.approval !== reviewedAction(db, row.job) ||
      row.approval !== reviewedAction(db, row.run, true) ||
      !eligible(g)
    )
      return;
    const grant = access.find(row.permission);

    if (
      !grant ||
      grant.revision !== 1 ||
      grant.state !== "active" ||
      grant.principal !== g.issuedBy ||
      grant.issuer !== "automations" ||
      grant.contract !== "team.schedule" ||
      grant.duration !== "rule" ||
      !grant.request.scope.unattended ||
      grant.request.scope.rule?.id !== request ||
      grant.request.scope.resourceId !== row.approval ||
      !grant.expiresAt ||
      grant.expiresAt <= Date.now() ||
      !directory.activeGrantSession(g.issuedBy, grant.sessionId)
    )
      return;

    return { id: grant.id, revision: grant.revision };
  }

  function settle(row: Record, status: "skipped" | "done" | "failed") {
    if (!row.run || !row.approval) hold();
    db.transaction(() => {
      if (
        !closeAutomationRun(db, {
          runId: row.run!,
          reviewedRevision: row.approval!,
          now: Date.now(),
          status: status === "done" ? "succeeded" : status,
          ...(status === "failed" && {
            error: "Check the original Team receipt.",
          }),
          ...(status === "skipped" && {
            skipReason: "Room approval expired or access changed.",
          }),
        })
      )
        hold();
      db.prepare(
        "UPDATE bot_team_slots SET state=? WHERE request=? AND state='running'",
      ).run(status, row.request);
    }).immediate();
  }

  function cancel(g: Grant) {
    for (const row of db
      .prepare<[string], Record>(
        "SELECT * FROM bot_team_slots WHERE grant_id=? AND permission IS NOT NULL AND state IN ('approved','running')",
      )
      .all(g.id)) {
      const p = access.find(row.permission!);

      if (p?.state === "active")
        access.revoke(p, "Room access withdrawn", Date.now());
    }

    db.prepare(`UPDATE automations SET enabled=0,next_run_at=NULL WHERE id IN
     (SELECT job FROM bot_team_slots WHERE grant_id=? AND state='approved')`).run(
      g.id,
    );
    db.prepare(
      "UPDATE bot_team_slots SET state='skipped' WHERE grant_id=? AND state IN ('pending','approved')",
    ).run(g.id);
  }

  return {
    propose(request, runAt) {
      const { grant: g } = request;
      validateOnceDefinition({ runAt, now: Date.now() });

      if (
        !eligible(g) ||
        runAt >= g.expiresAt ||
        !request.messageId ||
        request.excerpt ||
        request.fact
      )
        hold();
      db.prepare(
        `INSERT INTO bot_team_slots(request,grant_id,question,message_id,run_at,state) VALUES (?,?,?,?,?,'pending')`,
      ).run(request.operationKey, g.id, request.text, request.messageId, runAt);
    },
    status(g, key) {
      const row = byKey.get(key);

      return row?.grant_id === g.id ? row.state : undefined;
    },
    list(g) {
      if (!eligible(g)) return [];

      return db
        .prepare<[string], Record>(
          "SELECT * FROM bot_team_slots WHERE grant_id=? ORDER BY run_at DESC",
        )
        .all(g.id)
        .map(projection);
    },
    decide(g, review, approve, ctx) {
      db.transaction(() => {
        const caller = ctx.experimental_callerUser,
          session = ctx.experimental_humanActionContext;

        const slot = byKey.get(review.requestId),
          selected = eligible(g);

        if (
          !slot ||
          !selected ||
          slot.grant_id !== g.id ||
          slot.state !== "pending" ||
          !isDeepStrictEqual(review, projection(slot)) ||
          ctx.experimental_caller.kind !== "client" ||
          ctx.callerSurface !== "app" ||
          ctx.experimental_signal.aborted ||
          caller?.role !== "owner" ||
          caller.userId !== g.issuedBy ||
          !session?.ownerAdminInteractive ||
          !session.ownerInteractive ||
          session.expiresAt <= Date.now() ||
          !("ownerKey" in session) ||
          session.ownerKey !== g.assignment.workspaceId ||
          !directory.activeGrantSession(caller.userId, session.sessionId)
        )
          hold();

        if (!approve) {
          db.prepare(
            "UPDATE bot_team_slots SET state='declined' WHERE request=?",
          ).run(slot.request);

          return;
        }

        validateOnceDefinition({ runAt: slot.run_at, now: Date.now() });

        const job = createAutomationId(),
          revision = approval(g, slot);

        createAutomation(db, {
          id: job,
          name: "Reviewed Team question",
          projectId: g.assignment.projectId,
          trigger: { triggerType: "once", runAt: slot.run_at },
          enabled: true,
          runMode: "agent",
          origin: "human",
          createdByThreadId: null,
          nextRunAt: slot.run_at,
          execution: {
            mode: "agent",
            prompt: "Private member answer",
            providerId: selected.providerId,
            model: selected.model,
            permissionMode: "accept-edits",
            reasoningLevel: selected.reasoning ?? "medium",
            environment: {
              type: "host",
              hostId: selected.hostId,
              workspace: { type: "personal" },
            },
          },
        });
        db.prepare("UPDATE automations SET bot_action=? WHERE id=?").run(
          revision,
          job,
        );
        const parent = access.get(g.id);

        const key = access.save(caller.userId, {
          projectId: g.assignment.projectId,
          operationId: "team-once-" + slot.request,
          revision: 1,
          required: true,
          scope: {
            ...parent.request.scope,
            operation: "team.schedule",
            resourceId: revision,
            purpose: "Run one approved room question",
            unattended: true,
            rule: { id: slot.request, revision: g.revision },
          },
        });

        access.issue(
          caller.userId,
          session.sessionId,
          {
            ...key,
            reviewId: slot.request,
            duration: "rule",
            expiresAt: Math.min(g.expiresAt, slot.run_at + 660000),
          },
          {
            issuer: parent.issuer,
            version: parent.version,
            artifact: parent.artifact,
            contract: "team.schedule",
            connectionRevision: g.assignment.routeRevision,
            accountLabel: g.assignment.routeLabel,
            resourceLabel: "One room question for @" + g.assignment.handle,
          },
          Date.now(),
        );
        const permission = access.latest(caller.userId, key);

        if (!permission) hold();
        db.prepare(
          "UPDATE bot_team_slots SET state='approved',approval=?,job=?,permission=? WHERE request=?",
        ).run(revision, job, permission.id, slot.request);
      }).immediate();
    },
    permission,
    cancel,
    bind(run) {
      if (dispatch)
        throw new Error("The Team slot owner is already registered.");
      dispatch = run;

      return () => {
        if (dispatch === run) dispatch = undefined;
      };
    },
    async due(id, now) {
      const row = db
        .prepare<[string], Record>(
          "SELECT * FROM bot_team_slots WHERE job=? AND state='approved'",
        )
        .get(id);

      if (!row || !row.approval || row.run_at > now) return;

      const claim = claimAutomationScheduledRun(db, {
        automationId: id,
        expectedNextRunAt: row.run_at,
        newNextRunAt: null,
        now,
        reviewedRevision: row.approval,
        persistClaim(run) {
          db.prepare("UPDATE automation_runs SET bot_action=? WHERE id=?").run(
            row.approval,
            run.id,
          );

          if (
            db
              .prepare(
                "UPDATE bot_team_slots SET state='running',run=? WHERE request=? AND state='approved'",
              )
              .run(run.id, row.request).changes !== 1
          )
            hold();
        },
      });

      if (!claim.advanced) return;
      row.run = claim.run.id;
      const grant = owner.grants.list(null).find((g) => g.id === row.grant_id);

      if (
        !grant ||
        !dispatch ||
        !permission(grant, row.request) ||
        now - row.run_at > 60000
      )
        return settle(row, "skipped");

      active.add(row.request);

      try {
        await dispatch({
          grant,
          operationKey: row.request,
          messageId: row.message_id,
          text: row.question,
          excerpt: null,
        });
      } catch (error) {
        settle(row, "failed");
        throw error;
      } finally {
        active.delete(row.request);
      }

      settle(
        row,
        permission(grant, row.request) &&
          owner.runs?.load(row.request)?.result.state === "answered"
          ? "done"
          : "failed",
      );
    },
    recover() {
      for (const row of db
        .prepare<[], Record>(
          "SELECT * FROM bot_team_slots WHERE state='running'",
        )
        .all()) {
        if (active.has(row.request)) continue;
        settle(
          row,
          owner.runs?.load(row.request)?.result.state === "answered"
            ? "done"
            : "failed",
        );
      }
    },
  };
}
