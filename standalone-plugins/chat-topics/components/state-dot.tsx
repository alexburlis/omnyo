import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { ChatSpinner } from "./chat-spinner.tsx";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import {
  isStopping,
  queuedOnly,
  rootAttention,
  type ChatMarker,
  type ChatNode,
  type ChatState,
} from "../lib/grouping.ts";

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
  if (isStopping(node.thread, node.state)) return "stop";

  return node.state === "run" && queuedOnly(node.thread) ? "que" : DOT_OF_STATE[node.state];
}

export function rootDot(node: ChatNode): DotKind {
  return rootAttention(node).asking ? "need" : nodeDot(node);
}

const MARKER_LABEL = {
  unread: "Unread result",
  fast: "Fast mode",
  ultrafast: "Ultrafast mode",
};

export function ChatRowMarker({ marker }: { marker: ChatMarker }) {
  if (marker === null) return null;

  if (marker === "unread") return <span className="ct-unread-dot" aria-hidden />;
  const bolt = marker === "fast" ? "M6.5 0 0 6h3L1.5 10 8 4H5Z" : "M3.5 0 0 6h1.5L.5 10 4 4H2.5Z";

  return (
    <svg className="ct-speed" data-speed-tier={marker} viewBox="0 0 8 10" aria-hidden>
      <path d={bolt} />
      {marker === "ultrafast" && <path d={bolt} transform="translate(4 0)" />}
    </svg>
  );
}

const AGENT_LABEL = "Started by an agent";

export function AgentBadge() {
  return (
    <span className="ct-agent-badge" title={AGENT_LABEL} aria-hidden>
      <svg viewBox="0 0 12 12" fill="currentColor">
        <path
          fillRule="evenodd"
          d="M5.25 3V2.5a1.3 1.3 0 1 1 1.5 0V3H8.5A2.5 2.5 0 0 1 11 5.5v3A2.5 2.5 0 0 1 8.5 11h-5A2.5 2.5 0 0 1 1 8.5v-3A2.5 2.5 0 0 1 3.5 3ZM3.5 6v1.5a.75.75 0 0 0 1.5 0V6a.75.75 0 0 0-1.5 0ZM7 6v1.5a.75.75 0 0 0 1.5 0V6a.75.75 0 0 0-1.5 0Z"
        />
      </svg>
    </span>
  );
}

export function chatRowLabel(
  title: string,
  marker: ChatMarker,
  selected: boolean,
  agentLaunched?: boolean,
): string {
  const origin = agentLaunched ? `${title}. ${AGENT_LABEL}` : title;
  const label = marker === null ? origin : `${origin}. ${MARKER_LABEL[marker]}`;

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
