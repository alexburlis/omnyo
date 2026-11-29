import {
  threadScope as domainThreadScope,
  turnScope as domainTurnScope,
  type ThreadEvent,
  type ThreadEventType,
} from "@omnyo/domain";
import { createDeltaAssembler } from "../assembler/delta-assembler.js";
import type { ThreadDelta } from "../thread-delta.js";

export function createDeltaTranslationTestHarness<TInput>(args: {
  providerId: string;
  threadId?: string;
  translate: (input: TInput) => readonly ThreadDelta[];
}) {
  const threadId = args.threadId ?? "thread-1";

  const createAssembler = () =>
    createDeltaAssembler({
      providerId: args.providerId,
      textDeltaFlushMs: 0,
      now: () => 0,
    });

  const send = (...inputs: TInput[]): ThreadEvent[] => {
    const assembler = createAssembler();
    const events: ThreadEvent[] = [];

    for (const input of inputs) {
      const deltas = args.translate(input);

      if (deltas.length > 0) {
        events.push(...assembler.assemble({ threadId, deltas }));
      }
    }

    return events;
  };

  const eventsOfType = <T extends ThreadEventType>(
    events: readonly ThreadEvent[],
    type: T,
  ) =>
    events.filter(
      (event): event is Extract<ThreadEvent, { type: T }> =>
        event.type === type,
    );

  return {
    threadId,
    createAssembler,
    send,
    eventsOfType,
    startedItems: (events: readonly ThreadEvent[]) =>
      eventsOfType(events, "item/started").map((event) => event.item),
    completedItems: (events: readonly ThreadEvent[]) =>
      eventsOfType(events, "item/completed").map((event) => event.item),
    threadScope: () => domainThreadScope(),
    turnScope: (turnId: string) => domainTurnScope(turnId),
    turnId: (events: readonly ThreadEvent[]) => {
      const started = eventsOfType(events, "turn/started")[0];

      return started?.scope.kind === "turn" ? started.scope.turnId : undefined;
    },
  };
}
