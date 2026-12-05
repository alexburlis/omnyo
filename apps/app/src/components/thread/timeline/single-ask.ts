import type { PendingInteraction } from "@omnyo/domain";
import type { TimelineRow } from "@omnyo/server-contract";
import { blocksTurn } from "../pending-interactions/interaction-request";

export function isBlockingBannerInteraction(
  interaction: PendingInteraction,
): boolean {
  return (
    blocksTurn(interaction) &&
    (interaction.status === "pending" || interaction.status === "resolving")
  );
}

export function hideBannerPendingTimelineRows(
  rows: TimelineRow[],
  displayedInteractions: readonly PendingInteraction[] | undefined,
): TimelineRow[] {
  const active =
    displayedInteractions?.filter(isBlockingBannerInteraction) ?? [];

  if (active.length === 0) return rows;

  const questions = new Set(
    active
      .filter((interaction) => interaction.payload.kind === "user_question")
      .map((interaction) => `${interaction.threadId}:${interaction.id}`),
  );

  const commands = new Set(
    active.flatMap((interaction) =>
      interaction.payload.kind === "approval" &&
      interaction.payload.subject.kind === "command"
        ? [`${interaction.threadId}:${interaction.payload.subject.itemId}`]
        : [],
    ),
  );

  const filter = (source: TimelineRow[]): TimelineRow[] => {
    let changed = false;
    const kept: TimelineRow[] = [];

    for (const row of source) {
      if (
        row.kind === "work" &&
        row.status === "pending" &&
        ((row.workKind === "question" &&
          (row.lifecycle === "pending" || row.lifecycle === "resolving") &&
          questions.has(`${row.threadId}:${row.interactionId}`)) ||
          (row.workKind === "command" &&
            row.approvalStatus === "waiting_for_approval" &&
            commands.has(`${row.threadId}:${row.callId}`)))
      ) {
        changed = true;
        continue;
      }

      if (row.kind === "turn" && row.children !== null) {
        const children = filter(row.children);

        if (children !== row.children) {
          changed = true;

          if (row.status !== "pending" || children.length > 0)
            kept.push({ ...row, children });
          continue;
        }
      }

      if (
        row.kind === "work" &&
        row.workKind === "delegation" &&
        row.childRows !== null
      ) {
        const childRows = filter(row.childRows);

        if (childRows !== row.childRows) {
          changed = true;
          kept.push({ ...row, childRows });
          continue;
        }
      }

      kept.push(row);
    }

    return changed ? kept : source;
  };

  return filter(rows);
}
