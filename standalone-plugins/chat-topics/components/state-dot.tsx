import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { ChatSpinner } from "./chat-spinner.tsx";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import { isStopping, rootAttention, type ChatNode, type ChatState } from "../lib/grouping.ts";

export type DotKind = "need" | "failed" | "blk" | "run" | "stop" | "que" | "ext" | "done" | "idle";

export const DOT_OF_STATE: Readonly<Record<ChatState, DotKind>> = {
  need: "need",
  failed: "failed",
  blk: "blk",
  run: "run",
  que: "que",
  ext: "ext",
  done: "done",
  idle: "idle",
};

export const DOT_LABEL: Readonly<Record<DotKind, string>> = {
  need: "Needs you",
  failed: "Failed",
  blk: "Blocked",
  run: "Working",
  stop: "Stopping",
  que: "Waiting",
  ext: "External",
  done: "Ready to archive",
  idle: "Open",
};

export const SHARED_MARK: Readonly<Partial<Record<DotKind, StatusTone>>> = {
  need: "warning",
  failed: "error",
  que: "pending",
  done: "success",
};

export function nodeDot(node: Pick<ChatNode, "state" | "thread">): DotKind {
  return isStopping(node.thread, node.state) ? "stop" : DOT_OF_STATE[node.state];
}

export function rootDot(node: ChatNode): DotKind {
  return rootAttention(node).asking ? "need" : nodeDot(node);
}

export function UnreadDot() {
  return <span className="ct-unread-dot" aria-hidden />;
}

export function chatRowLabel(title: string, unread: boolean, selected: boolean): string {
  const label = unread ? `${title}. Unread result` : title;

  return selected ? `${label}, selected` : label;
}

interface StateDotProps {
  kind: DotKind;
  label: string | null;
  agents?: number;
  thread?: PluginSidebarThread;
}

export function StateDot({ kind, label, agents = 0, thread }: StateDotProps) {
  const counted = kind === "run" && agents > 0;
  const shared = SHARED_MARK[kind];

  const named =
    label !== null && counted
      ? `${label} · ${agents} ${agents === 1 ? "subchat or subagent" : "subchats and subagents"}`
      : label;

  return (
    <span
      className="ct-dot"
      data-dot={kind}
      data-agents={counted ? agents : undefined}
      role={named === null ? undefined : "img"}
      aria-hidden={named === null ? true : undefined}
      aria-label={named ?? undefined}
      title={named ?? undefined}
    >
      {kind === "run" ? (
        <ChatSpinner thread={thread} />
      ) : shared === undefined ? (
        <svg className="ct-dot-ring" viewBox="0 0 10 10" aria-hidden>
          <circle
            className="stroke-[color-mix(in_oklab,var(--foreground)_18%,transparent)]"
            cx="5"
            cy="5"
            r="4.2"
          />
          <path d="M5 .8A4.2 4.2 0 0 1 9.2 5" />
        </svg>
      ) : (
        <StatusDot tone={shared} />
      )}
      {counted ? (
        <span className="ct-dot-count" data-wide={agents > 9} aria-hidden>
          {agents}
        </span>
      ) : null}
    </span>
  );
}
