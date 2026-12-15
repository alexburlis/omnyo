import type { AssignmentRef, BotLocal } from "./bot-profile-contract.js";

export function assignmentRef({
  assignmentId,
  projectId,
  generation,
  revision,
}: AssignmentRef): AssignmentRef {
  return { assignmentId, projectId, generation, revision };
}

export function emptyLocal(): BotLocal {
  return {
    instructions: "",
    pinned: false,
    hostId: null,
    providerId: null,
    model: null,
    reasoning: null,
    ceiling: "interactive",
    backgroundLimit: 0,
  };
}
