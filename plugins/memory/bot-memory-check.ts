import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import { factSchema, type Evidence } from "./bot-memory-contract.js";
import { hash, Knowledge, type MemoryAccess } from "./bot-memory-data.js";
import {
  proposeObservations,
  settleObservations,
  type Observation,
} from "./bot-memory-learning.js";
import {
  settings,
  type LearningPolicy,
  type Library,
  type Turn,
} from "./bot-memory-turn.js";

type Directory = NonNullable<BotSourceDirectory["knowledge"]>;

export type CheckKey = Parameters<NonNullable<Directory["privateCheck"]>>[0];

export function currentCheck(directory: Directory, key: CheckKey, e: Evidence) {
  return checkedValue(directory, key, e) !== null;
}

export function checkedValue(directory: Directory, key: CheckKey, e: Evidence) {
  const proof = directory.privateCheck?.(key);

  return !!proof &&
    e.issuer === "local-check" &&
    e.proof === "verified-test" &&
    e.object === key.requestId &&
    e.revision === proof.receipt &&
    e.digest === proof.digest &&
    e.authorization === proof.inputDigest
    ? "Run " + proof.step
    : null;
}

export function prepareCheck(
  directory: Directory,
  library: Library,
  key: CheckKey,
  access: MemoryAccess,
  permitted: LearningPolicy,
) {
  if (!access.current()) return null;

  const k = new Knowledge(library.db, access);
  const initial = settings(k, permitted);

  if (!initial.effective.automatic) return null;

  return () => {
    if (
      !access.current() ||
      settings(k, permitted).revision !== initial.revision
    )
      return;
    const proof = directory.privateCheck?.(key);

    if (!proof) return;

    const {
      anchor,
      resource,
      revision,
      receipt,
      worker,
      digest,
      inputDigest,
      check,
    } = proof;

    const evidence = {
      issuer: "local-check",
      object: key.requestId,
      proof: "verified-test",
      revision: receipt,
      authorization: inputDigest,
      digest,
    };

    const turn: Turn = {
      access,
      requestId: key.requestId,
      origin: "private",
      threadId: worker,
      turnId: hash(["verified-check", key.requestId]),
      contextId: worker,
      purpose: "verified-check",
      inputDigest,
      permitted,
    };

    const failure = "Invalid " + check;

    const value = "Run " + proof.step;

    const observation: Observation = {
      actor: access.actor,
      requestId: key.requestId,
      origin: turn.origin,
      purpose: turn.purpose,
      inputDigest,
      resultId: receipt,
      provenance: "durable",
      ambiguous: false,
      fact: factSchema.parse({
        kind: "procedure",
        subject: resource,
        property: failure,
        qualifier: revision,
        anchors: [anchor],
        conditions: "After editing " + anchor,
        exception: "Syntax only. Review runtime behavior separately.",
        value,
        summary: value,
        evidence: [evidence],
        observedAt: Date.now(),
      }),
      basis: {
        kind: "procedure",
        resource,
        anchor,
        failure,
        operation: key.requestId,
        check,
        result: "verified",
        cause: "omitted",
      },
    };

    proposeObservations(library, turn, { observations: [digest] });
    settleObservations(library, turn, {
      settlement: () => ({
        phase: "completed",
        requestId: key.requestId,
        resultId: receipt,
        inputDigest,
        checks: [
          { operation: key.requestId, check, digest, outcome: "passed" },
        ],
      }),
      observation: (_, id) => (id === digest ? observation : null),
      current: (_, item) =>
        item === observation &&
        access.current() &&
        currentCheck(directory, key, evidence),
      authorize: (_, item, authority) =>
        item === observation ? { ...access, authority } : null,
    });
  };
}
