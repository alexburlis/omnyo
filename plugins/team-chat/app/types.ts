import {
  GENERAL_CHANNEL_ID,
  type ChannelSummary,
  type TeamProfile,
} from "../contract-shared";

export type TeamChatRoute =
  | { kind: "threads" }
  | { kind: "import" }
  | { kind: "export" }
  | { kind: "channel"; channelId: string; rootMessageId: string | null };

export function parseTeamChatSubPath(subPath: string): TeamChatRoute {
  const cleaned = subPath.split(/[?#]/u, 1)[0]!.replace(/^\/+|\/+$/gu, "");

  if (cleaned === "threads") {
    return { kind: "threads" };
  }

  if (cleaned === "import") {
    return { kind: "import" };
  }

  if (cleaned === "export") {
    return { kind: "export" };
  }

  const parts = cleaned.split("/").filter(Boolean);

  if (parts[0] === "c" && parts[1]) {
    if (parts[2] === "t" && parts[3]) {
      return {
        kind: "channel",
        channelId: decodeURIComponent(parts[1]),
        rootMessageId: decodeURIComponent(parts[3]),
      };
    }

    return {
      kind: "channel",
      channelId: decodeURIComponent(parts[1]),
      rootMessageId: null,
    };
  }

  return {
    kind: "channel",
    channelId: GENERAL_CHANNEL_ID,
    rootMessageId: null,
  };
}

export function buildChannelSubPath(
  channelId: string,
  rootMessageId?: string | null,
): string {
  const base = `c/${encodeURIComponent(channelId)}`;

  return rootMessageId
    ? `${base}/t/${encodeURIComponent(rootMessageId)}`
    : base;
}

export function channelDisplayName(
  channel: ChannelSummary,
  profilesById: ReadonlyMap<string, TeamProfile>,
  currentUserId?: string,
): string {
  if (channel.kind === "dm") {
    if (channel.isGroupDm || channel.memberUserIds.length > 2) {
      const others = channel.memberUserIds
        .filter((uid) => !currentUserId || uid !== currentUserId)
        .map((uid) => profilesById.get(uid)?.displayName ?? uid)
        .sort((a, b) => a.localeCompare(b));

      if (others.length > 0) {
        return others.join(", ");
      }

      return channel.name ?? "Group DM";
    }

    if (
      channel.memberUserIds.length === 1 ||
      (currentUserId && channel.dmPeerUserId === currentUserId)
    ) {
      const selfId =
        channel.dmPeerUserId ?? channel.memberUserIds[0] ?? currentUserId;

      const self = selfId ? profilesById.get(selfId) : undefined;

      return `${self?.displayName ?? selfId ?? "You"} (you)`;
    }

    const peer = channel.dmPeerUserId
      ? profilesById.get(channel.dmPeerUserId)
      : undefined;

    return peer?.displayName ?? channel.dmPeerUserId ?? "Direct message";
  }

  return channel.name ?? channel.slug ?? channel.id;
}

const clockTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const dayDividerFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

const clockTimeCache = new Map<number, string>();

const dayLabelCache = new Map<string, string>();

const MAX_FORMAT_CACHE = 512;

let cachedTodayAtMs = 0;

let cachedStartOfTodayMs = 0;

let cachedEndOfTodayMs = 0;

function getStartOfTodayMs(nowMs: number): number {
  if (
    nowMs < cachedStartOfTodayMs ||
    nowMs >= cachedEndOfTodayMs ||
    nowMs - cachedTodayAtMs > 30_000
  ) {
    const now = new Date(nowMs);
    cachedStartOfTodayMs = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    ).getTime();
    cachedEndOfTodayMs = cachedStartOfTodayMs + 86_400_000;
    cachedTodayAtMs = nowMs;
  }

  return cachedStartOfTodayMs;
}

export function formatClockTime(ms: number): string {
  try {
    const minuteKey = Math.floor(ms / 60_000);
    const cached = clockTimeCache.get(minuteKey);

    if (cached !== undefined) return cached;

    const formatted = clockTimeFormatter.format(ms);

    if (clockTimeCache.size >= MAX_FORMAT_CACHE) {
      const oldest = clockTimeCache.keys().next().value;

      if (oldest !== undefined) clockTimeCache.delete(oldest);
    }

    clockTimeCache.set(minuteKey, formatted);

    return formatted;
  } catch {
    return "";
  }
}

export function formatDayDivider(ms: number): string {
  const target = new Date(ms);
  const startOfToday = getStartOfTodayMs(Date.now());

  const startOfTarget = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate(),
  ).getTime();

  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);

  if (diffDays === 0) return "Today";

  if (diffDays === 1) return "Yesterday";

  const key = `${target.getFullYear()}-${target.getMonth()}-${target.getDate()}`;
  const cached = dayLabelCache.get(key);

  if (cached !== undefined) return cached;

  const formatted = dayDividerFormatter.format(target);

  if (dayLabelCache.size >= MAX_FORMAT_CACHE) {
    const oldest = dayLabelCache.keys().next().value;

    if (oldest !== undefined) dayLabelCache.delete(oldest);
  }

  dayLabelCache.set(key, formatted);

  return formatted;
}

export function isSameDay(leftMs: number, rightMs: number): boolean {
  if (Math.abs(leftMs - rightMs) > 86_400_000) return false;
  const a = new Date(leftMs);
  const b = new Date(rightMs);

  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;

  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRelativeReply(ms: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));

  if (diffSec < 60) return "just now";

  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;

  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;

  return formatDayDivider(ms);
}
