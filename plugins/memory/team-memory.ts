import type { TeamFacts } from "@omnyo/plugin-sdk";
import { hash, requireMemory } from "./bot-memory-data.js";
import { learningSchema } from "./bot-memory-contract.js";
import type { BotMemoryStore, MemoryAccess } from "./bot-memory.js";

export function teamMemory(store: BotMemoryStore): TeamFacts {
  return (scope, actor, current, invalidate, change) => {
    requireMemory(
      current() &&
        (scope.audienceKind === "room" || scope.audienceKind === "member"),
    );

    const access: MemoryAccess = {
      actor,
      scope,
      authority: "reader",
      automaticLearning: false,
      revision: hash(scope),
      current,
      authorized: (e) =>
        e.issuer === "team-chat" &&
        e.proof === "explicit-edit" &&
        e.authorization === scope.audience &&
        e.digest === e.revision &&
        current(),
      uses: () => [],
      invalidate,
    };

    if (change) {
      if (change.kind === "save")
        requireMemory(
          Math.abs(change.reviewedAt - Date.now()) <= 300000 &&
            change.literal === change.literal.trim() &&
            change.literal.length <= 400 &&
            change.literal.length > 0,
        );

      const intent =
        change.kind === "forget"
          ? { kind: "forget" as const, head: change.head }
          : learningSchema.parse({
              kind: "learn",
              operation: "save",
              inputs: [],
              reason: "Saved explicitly for this bot conversation.",
              outputs: [
                {
                  expected: null,
                  fact: {
                    subject: "Conversation",
                    property: hash(change.literal),
                    kind: "fact",
                    summary: change.literal,
                    value: change.literal,
                    observedAt: change.reviewedAt,
                    evidence: [
                      {
                        issuer: "team-chat",
                        object: change.reviewId,
                        proof: "explicit-edit",
                        authorization: scope.audience,
                        digest: hash(change.literal),
                        revision: hash(change.literal),
                      },
                    ],
                  },
                },
              ],
            });

      store.changeTeamFact(
        { ...access, authority: "member" },
        change.reviewId,
        intent,
      );
    }

    return store
      .lookup(access)
      .map(({ id, version, deletionGeneration, summary }) => ({
        id,
        version,
        deletionGeneration,
        summary,
      }));
  };
}
