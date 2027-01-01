import { ReadingList } from "@omnyo/shared-ui/resource-list";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_useAppNavigate,
  experimental_usePluginId,
  usePluginResource,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type ExperimentalProjectSidebarGroup,
  type ExperimentalProjectSidebarItem,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { StatusBadge } from "@/components/ui/status-row";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  LIVE_CHANGED,
  type chatImportRpc,
  type LiveChat,
  type LiveMachine,
} from "../contract.js";
import {
  formatRelativeTime,
  projectLabel,
  PROVIDER_LABELS,
} from "../service.js";
import { LiveTranscript } from "./LiveTranscript.js";

export const CLI_PANEL = "cli-chats";

export type Row = LiveChat & { hostId: string; machine: string };

function rows(machines: LiveMachine[] = []): Row[] {
  return machines
    .flatMap(({ hostId, name, result }) =>
      result.status === "ready"
        ? result.chats.map((chat) => ({ ...chat, hostId, machine: name }))
        : [],
    )
    .sort(
      (a, b) => b.lastMessageAt - a.lastMessageAt || a.id.localeCompare(b.id),
    );
}

function useLiveList() {
  const rpc = useRpc<typeof chatImportRpc>();

  return usePluginResource({
    key: ["live-cli"],
    staleTime: 15_000,
    load: () => rpc.call("live", null, { handlesConnectionFailure: true }),
  });
}

function useLiveFeed() {
  const resource = useLiveList();
  const { refresh, data, status } = resource;
  const connected = useRealtimeConnectionState();
  const enabled = !!data?.length || status === "error";
  const pending = useRef(false);
  const previous = useRef(connected);

  const reconcile = useCallback(() => {
    void refresh().catch(() => undefined);
  }, [refresh]);

  useEffect(() => {
    if (connected === "connected" && previous.current !== "connected") {
      reconcile();
    }

    previous.current = connected;
  }, [connected, reconcile]);

  useRealtime(LIVE_CHANGED, () => {
    if (document.hidden) return;

    if (resource.isRefreshing || status === "loading") pending.current = true;
    else reconcile();
  });

  useEffect(() => {
    if (!pending.current || resource.isRefreshing || status === "loading")
      return;
    pending.current = false;
    reconcile();
  }, [resource.isRefreshing, status, reconcile]);

  useEffect(() => {
    const resume = () => {
      if (!document.hidden) reconcile();
    };

    document.addEventListener("visibilitychange", resume);
    const timer = enabled ? setInterval(resume, 45_000) : undefined;

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enabled, reconcile]);

  return resource;
}

type SaveState =
  | { status: "idle" | "saving" }
  | { status: "failed"; message: string };

export function LiveSwitch({
  hostId,
  hideViewLink = false,
}: {
  hostId: string | null;
  hideViewLink?: boolean;
}) {
  const rpc = useRpc<typeof chatImportRpc>();
  const live = useLiveList();
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const machine = live.data?.find((entry) => entry.hostId === hostId);
  const navigate = experimental_useAppNavigate();

  async function toggle(enabled: boolean) {
    if (!hostId) return;
    setSave({ status: "saving" });

    try {
      await rpc.call("setLive", { hostId, enabled });
      setSave({ status: "idle" });
    } catch (error) {
      setSave({
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      live.invalidate();
    }
  }

  if (!hostId) return null;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-3">
        <label className="flex min-w-0 items-center gap-2 text-sm">
          <Switch
            aria-label="Show live CLI chats"
            checked={!!machine}
            disabled={save.status === "saving" || !live.data}
            onCheckedChange={toggle}
          />
          Show live CLI chats
        </label>
        {hideViewLink ? null : (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => navigate.toPluginPanel(CLI_PANEL)}
          >
            View CLI chats
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Show Codex and Claude Code chats active in the last hour on this
        machine. Import only the ones you want to keep.
      </p>
      {save.status === "failed" ? <p role="alert">{save.message}</p> : null}
      {live.status === "error" ? (
        <p role="alert">Couldn’t load live chat settings.</p>
      ) : null}
      {machine?.result.status === "unavailable" ? (
        <p role="alert">{machine.result.message}</p>
      ) : null}
    </div>
  );
}

export function useProjectChats(): ExperimentalProjectSidebarGroup[] {
  const pluginId = experimental_usePluginId();
  const { data, status } = useLiveList();
  const groups = new Map<string, ExperimentalProjectSidebarItem[]>();

  if (status !== "success") return [];

  for (const chat of rows(data)) {
    if (chat.project.kind !== "existing") continue;
    const projectId = chat.project.projectId;
    const items = groups.get(projectId) ?? [];
    items.push({
      id: chat.id,
      icon: "Terminal",
      label: chat.title,
      href: `/plugins/${pluginId}/${CLI_PANEL}/${chat.id}`,
      experimental_badge: { label: "CLI", tone: "info" },
    });
    groups.set(projectId, items);
  }

  return Array.from(groups, ([projectId, items]) => ({ projectId, items }));
}

export function ExternalChatCard() {
  const navigate = experimental_useAppNavigate();
  const { data, status } = useLiveFeed();
  const chats = status === "success" ? rows(data) : [];

  const issue =
    status === "error" || data?.some((m) => m.result.status === "unavailable");

  if (!chats.length && (!issue || !data?.length)) return null;

  return (
    <button
      type="button"
      className="mx-2 flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-state-hover"
      onClick={() => navigate.toPluginPanel(CLI_PANEL)}
    >
      <Icon name="Terminal" className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">
          External CLI chats{chats.length ? ` · ${chats.length}` : ""}
        </span>{" "}
        <span className="block truncate text-muted-foreground">
          {chats[0]?.title ?? "Discovery unavailable"}
        </span>
      </span>
      {issue ? (
        <Icon
          name="AlertCircle"
          aria-label="Discovery unavailable"
          className="size-4"
        />
      ) : null}
    </button>
  );
}

export function ExternalChats({ subPath }: PluginNavPanelProps) {
  const navigate = experimental_useAppNavigate();
  const pluginId = experimental_usePluginId();
  const feed = useLiveFeed();
  const chats = feed.status === "success" ? rows(feed.data) : [];
  const selected = chats.find((row) => row.id === subPath);

  const unavailable =
    feed.data?.length &&
    feed.data.every((machine) => machine.result.status === "unavailable");

  const configure = () =>
    navigate.experimental_navigateToPath?.(`/settings/plugins/${pluginId}`);

  const back = () => navigate.toPluginPanel(CLI_PANEL);

  return (
    <ReadingList
      name="external-chats"
      pending={feed.status === "loading"}
      position={subPath ? null : undefined}
      className="h-full min-h-0 overflow-y-auto"
    >
      <div
        className={cn(
          "mx-auto max-w-3xl space-y-4 p-4 sm:p-6",
          selected && "flex h-full flex-col",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          {subPath ? (
            <Button variant="ghost" size="sm" onClick={back}>
              <Icon name="ArrowLeft" aria-hidden /> All CLI chats
            </Button>
          ) : (
            <h2 className="font-medium">External CLI chats</h2>
          )}
          <Button size="sm" variant="soft" onClick={configure}>
            Chat import settings
          </Button>
        </div>
        {feed.status === "loading" ? <p>Looking for chats…</p> : null}
        {feed.status === "error" ? (
          <p role="alert">
            Couldn’t refresh CLI chats.{" "}
            <Button variant="soft" size="xs" onClick={feed.invalidate}>
              Retry
            </Button>
          </p>
        ) : null}
        {feed.data?.map(({ hostId, name, result }) =>
          result.status === "unavailable" ? (
            <p
              key={hostId}
              role="alert"
              className="text-sm text-destructive-text"
            >
              {name} · {result.message}
            </p>
          ) : null,
        )}
        {selected ? (
          <LiveTranscript
            key={selected.id + selected.sourcePath}
            chat={selected}
            onImport={feed.invalidate}
          />
        ) : null}
        {feed.status === "success" && !selected && !unavailable ? (
          <>
            {subPath ? (
              <p role="status">This chat is no longer in the live list.</p>
            ) : null}
            <p className="text-sm text-muted-foreground">
              {!feed.data?.length
                ? "Turn on live CLI chats in Chat import settings for each machine you want to watch."
                : chats.length
                  ? "Chats active in the last hour. Open one to follow new messages."
                  : "No external CLI chats to show from the last hour."}
            </p>
            <ul className="divide-y divide-border">
              {chats.map((chat) => (
                <li key={chat.id} data-reading-row={chat.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 rounded-md p-3 text-left hover:bg-state-hover"
                    onClick={() =>
                      navigate.toPluginPanel(CLI_PANEL, { subPath: chat.id })
                    }
                  >
                    <Icon
                      name="Terminal"
                      aria-hidden
                      className="size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {chat.title}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {[
                          PROVIDER_LABELS[chat.providerId],
                          chat.machine,
                          projectLabel(chat.project),
                          formatRelativeTime(chat.lastMessageAt, Date.now()),
                        ].join(" · ")}
                      </span>
                    </span>
                    <StatusBadge tone="neutral">CLI</StatusBadge>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </ReadingList>
  );
}
