import { continuationLabel, type ChatNode } from "../lib/grouping.ts";
import { RowChip } from "./row-rail.tsx";

export function ContinuationMark({ node }: { node: Pick<ChatNode, "continuation"> }) {
  const label = continuationLabel(node);

  if (!label) return null;

  return (
    <span className="ct-continuation" data-chat-continuation="earlier">
      <RowChip
        icon="ArrowTurnBackward"
        label={label}
        description="Earlier chat. The conversation continues in the chat above."
        focusable={false}
      />
    </span>
  );
}
