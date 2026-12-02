import { z } from "zod";
import { inboxStatusOrderSchema } from "./inbox-layout.ts";
import { inboxSectionsPayloadSchema } from "./inbox-order.ts";
import { tagSchema } from "./tags.ts";

export const CHANGED_CHANNEL = "chat-topics-changed";

export const changedPayloadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("threads"), threadIds: z.array(z.string()) }),
  z.object({ kind: z.literal("tags"), tags: z.array(tagSchema) }),
  z.object({ kind: z.literal("inbox-sections"), sections: inboxSectionsPayloadSchema }),
  z.object({ kind: z.literal("inbox-status-order"), statusOrder: inboxStatusOrderSchema }),
]);

export type ChangedPayload = z.input<typeof changedPayloadSchema>;
