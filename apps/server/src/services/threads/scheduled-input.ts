import { createHash } from "node:crypto";
import { readCoordinatorStoreId, type DbConnection } from "@omnyo/db";
import type { BotIntent } from "@omnyo/domain";
import { BotLedger, botDigest } from "./bot-ledger.js";
import { sourceScope, type PrepareBotGrant } from "./bot-submissions.js";

function denied(): never {
  throw new Error("Review the selected schedule input.");
}

export function readScheduledInput(
  db: DbConnection,
  owner: { userId: string; actor: string },
  request: Omit<BotIntent, "storeId" | "route">,
  hostId: string,
  hostIdentity: string,
  inputId: string,
  verifyGrant: PrepareBotGrant,
  current: () => boolean,
  read: () => string | null,
  modelRoute?: Pick<
    BotIntent["route"],
    "providerId" | "model" | "reasoningLevel"
  >,
) {
  const grant = request.grants[0];
  const storeId = readCoordinatorStoreId(db);

  if (
    !storeId ||
    !grant ||
    request.grants.length !== 1 ||
    grant.issuer !== "automations" ||
    request.kind !== "check" ||
    request.rootId ||
    request.parentId ||
    request.executionConfinement ||
    request.mode !== "unattended" ||
    !request.rule ||
    request.purpose !== "source-read" ||
    request.audience !== "private" ||
    !current()
  )
    return denied();
  const attachment = grant.operation === "private.ask";

  if (
    attachment
      ? grant.resourceId !== request.projectId
      : grant.operation !== "schedule.input" || grant.resourceId !== inputId
  )
    return denied();

  const route: BotIntent["route"] = {
    hostId,
    hostIdentity,
    providerId: "source",
    profileId: null,
    model: "none",
    reasoningLevel: "none",
    environment: "coordinator",
    launcherRevision: grant.artifact,
    permissionMode: "accept-edits",
    tools: [],
    roots: [],
    destinations: [],
    credentialRefs: [],
    accountId: grant.accountId,
    accountRevision: grant.revision,
    allowanceId: grant.connectionRevision,
    routeId: request.operationKey,
  };

  const root = { ...request, route, storeId };
  const validUntil = Date.now() + 10000;

  const ledger = new BotLedger(db, (intent, actor) => {
    if (!current() || actor !== owner.actor) return denied();
    const scope = sourceScope(intent, grant, owner.userId);

    const call = verifyGrant(
      grant.grantId,
      grant.revision,
      {
        ...scope,
        purpose: attachment ? "private-ask" : "source-read",
        rule: null,
      },
      intent.operationKey,
      intent.roleRevision,
      attachment ? (modelRoute ?? denied()) : route,
    );

    if (
      call.duration !== "project" ||
      call.artifact !== grant.artifact ||
      call.issuer !== grant.issuer ||
      call.connectionRevision !== grant.connectionRevision ||
      call.grantId !== grant.grantId ||
      call.grantRevision !== grant.revision
    )
      return denied();

    return {
      kind: "verified",
      intentDigest: botDigest(intent),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      unattended: true,
      includedOnly: true,
      confinement: true,
      transcriptFence: true,
      manualQueued: false,
      limits: { reads: 1, wallMs: 10000 },
      allowance: {
        accountIdentity: owner.userId,
        upstream: "local-message",
        remaining: 1,
        validUntil,
        accountId: route.accountId,
        accountRevision: route.accountRevision,
        routeId: route.routeId,
        allowanceId: route.allowanceId,
        model: route.model,
      },
    };
  });

  return db.transaction(
    (tx) => {
      function start(intent: BotIntent) {
        const receipt = ledger.bind(tx, owner.actor, intent);

        if (receipt.state.phase !== "queued") return denied();
        const id = receipt.requestId;

        if (
          ledger.handoff(id, () => ledger.record(id, "started"), owner.actor)
            .state.phase !== "running"
        )
          return denied();

        return id;
      }

      const parent = start(root);
      const key = root.operationKey + ":read";

      const child = start({
        ...root,
        kind: "source",
        rootId: parent,
        parentId: parent,
        operationKey: key,
        attemptId: key,
      });

      const text = read();

      if (
        text === null ||
        !current() ||
        Date.now() >= validUntil ||
        Buffer.byteLength(text) > 65536 ||
        (!attachment &&
          createHash("sha256").update(text).digest("hex") !==
            grant.connectionRevision)
      )
        return denied();
      ledger.record(child, "completed");
      ledger.record(parent, "completed");

      return text;
    },
    { behavior: "immediate" },
  );
}
