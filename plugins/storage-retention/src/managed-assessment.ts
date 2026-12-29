import type {
  ManagedEvidence,
  ManagedInvestigation,
} from "./managed-contract.js";

export type RecoveryFacts = {
  owner: "unknown" | "open" | "settled" | "blocked";
  held: boolean;
  consumers: boolean;
  ownerRequired: boolean;
  released: boolean;
};

export function completeProof(evidence: ManagedEvidence) {
  return (
    evidence.declared > 0 &&
    evidence.matched === evidence.declared &&
    evidence.integrity === "complete" &&
    evidence.snapshotMatches &&
    evidence.idle &&
    evidence.unaccounted === 0 &&
    evidence.unsafeEntries === 0 &&
    evidence.protection === "protected" &&
    evidence.receipt === "match"
  );
}

export function assessRecovery(
  facts: RecoveryFacts,
  at: number,
  evidence?: ManagedEvidence,
): ManagedInvestigation {
  const result = (
    status: ManagedInvestigation["status"],
    reason: string,
  ): ManagedInvestigation => ({
    status,
    reason,
    checkedAt: at,
    ...(evidence && { evidence }),
  });

  if (facts.owner === "unknown")
    return result(
      "wait",
      "Retry when the owning chat and machine can be verified.",
    );

  if (facts.owner === "open")
    return result("wait", "The owning chat is open. Recheck after it ends.");

  if (facts.owner === "blocked" || facts.consumers)
    return result(
      "wait",
      "Wait for all work, consumers and chat holds to clear.",
    );

  if (facts.held)
    return result("wait", "Resolve the allocation hold before recovery.");

  if (!evidence || evidence.integrity === "unavailable")
    return result(
      "wait",
      "File checks are unavailable. Retry on the owning machine.",
    );

  if (evidence.protection === "missing")
    return result(
      "protect",
      "Protect the retained copy before considering cleanup.",
    );

  if (evidence.receipt === "different")
    return result(
      "confirm",
      "The saved destination record differs. Confirm the intended version with the owner.",
    );

  if (!evidence.snapshotMatches || evidence.integrity === "changed")
    return result(
      "investigate",
      "The allocation or its outputs changed. Inspect again before release.",
    );

  if (!evidence.idle)
    return result(
      "wait",
      "Wait for the host to confirm no process is using this folder.",
    );

  if (evidence.unsafeEntries || evidence.integrity !== "complete")
    return result(
      "investigate",
      "Inspection was incomplete or found unsafe entries. Keep the folder.",
    );

  if (evidence.declared === 0 || evidence.matched !== evidence.declared)
    return result(
      "confirm",
      "The owner must account for missing or undeclared outputs.",
    );

  if (evidence.receipt === "metadata-only")
    return result(
      "confirm",
      "Saved content matches but destination metadata changed. Renew the destination record.",
    );

  if (evidence.protection !== "protected" || evidence.receipt !== "match")
    return result(
      "confirm",
      "Confirm the retained paths and their protection with the owner.",
    );

  if (evidence.unaccounted && !facts.released)
    return result(
      "confirm",
      "The copies match. The owner must account for additional scratch files.",
    );

  if (facts.released)
    return result(
      "review",
      "A renewed owner release is awaiting explicit review.",
    );

  if (facts.ownerRequired)
    return result(
      "confirm",
      "The owner must explicitly release this allocation.",
    );

  return result(
    "ready",
    "Copies checked. A valid owner release is still required.",
  );
}
