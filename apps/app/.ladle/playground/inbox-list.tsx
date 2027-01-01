import { useState } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { Button } from "@omnyo/shared-ui/button";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  inboxGroups,
  visibleRows,
  type Chat,
  type Flow,
  type InboxView,
  type FlowEvent,
  type Group,
} from "./inbox";

const marks: Record<string, React.ReactNode> = {
  Omnyo: (
    <svg
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 507 405"
    >
      <g transform="translate(55.05000000000001 4.050000000000011) scale(6.2015625)">
        <path
          d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z"
          fill="#080808"
        />
        <circle cx="49.5" cy="14.5" r="6.5" fill="#ff4f17" />
      </g>
    </svg>
  ),
  Atlas: (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path fill="#5865df" d="M1 21 9 4q3-5 6 0l8 17h-6L12 9 7 21z" />
      <path fill="#8694ff" d="m12 13-3.5 8h7z" />
    </svg>
  ),
  Beacon: (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="10.8" fill="#178a75" />
      <path
        d="M5.2 12h3L11 6l2 12 2.3-6h3.5"
        stroke="white"
        fill="none"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  Cedar: (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="m12 1 7 8h-3l5 6h-4l5 5H2l5-5H3l5-6H5z" fill="#8653ce" />
      <path fill="#663aa2" d="M10 19h4v4h-4z" />
    </svg>
  ),
  Delta: (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path
        fill="#d18413"
        fillRule="evenodd"
        d="M12 1 23.5 21H.5zm0 9-4 7h8z"
      />
      <path fill="#f3b34d" d="M12 1 23.5 21H18L9.3 5.7z" />
    </svg>
  ),
  Ember: (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path
        fill="#e24f77"
        d="M11 1c6 4 6 7 6 9l2-3q4 5 2 10a9.7 9.7 0 0 1-18-3c0-6 7-7 8-13Z"
      />
      <path fill="#ffccd7" d="M12 10c6 7 4 11 0 11s-6-4 0-11Z" />
    </svg>
  ),
};

export function InboxMark({
  project,
  bot,
}: {
  project: string;
  bot?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center overflow-hidden rounded-[6px]",
        bot ? "h-5 bg-[#c2c2ca] text-[#111115]" : "size-[18px] bg-[#f4f4f6]",
      )}
      title={project}
    >
      <span
        className={cn(
          "grid place-items-center [&>svg]:size-4",
          bot
            ? "h-5 w-[21px] border-r border-[#a0a0a9] bg-[#d7d7de]"
            : "size-[18px]",
        )}
      >
        {marks[project]}
      </span>
      {bot && (
        <span className="w-[33px] text-center text-[10px] leading-none font-extrabold tracking-[.045em]">
          BOT
        </span>
      )}
    </span>
  );
}

const tones: Record<Flow["phase"], StatusTone> = {
  "Needs you": "warning",
  Failed: "error",
  Working: "active",
  Waiting: "pending",
  Results: "success",
};

function Row({
  chat,
  selected,
  open,
  view,
}: {
  chat: Chat;
  selected: boolean;
  open: () => void;
  view: InboxView;
}) {
  const flow = chat.flow!;
  const unread = flow.unread && flow.phase !== "Working";
  const state = flow.shelf ? "Shelf" : flow.phase;

  return (
    <button
      type="button"
      data-sidebar-thread-id={chat.id}
      data-status={state}
      data-unread={!!unread}
      aria-current={selected ? "page" : undefined}
      aria-label={[
        chat.title,
        chat.project,
        flow.bot ? "Bot" : null,
        state,
        unread ? "Unread" : null,
        chat.time,
      ]
        .filter(Boolean)
        .join(" · ")}
      title={chat.project + " · " + chat.title + " · " + state}
      className={cn("op-feed-row", selected && "bg-sidebar-accent")}
      onClick={open}
    >
      <InboxMark project={chat.project} bot={flow.bot && view !== "Bots"} />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13.5px] leading-[18px]",
            unread ? "font-semibold" : flow.bot ? "font-medium" : "font-normal",
          )}
        >
          {chat.title}
        </span>
        {!flow.bot && view === "Inbox" && (
          <span className="block truncate text-[12px] leading-4 text-muted-foreground">
            {flow.summary}
          </span>
        )}
      </span>
      {unread && (
        <span
          aria-label="Unread"
          className="size-1.5 shrink-0 rounded-full bg-success-foreground"
        />
      )}
      {flow.phase !== "Results" &&
        !(view === "Inbox" && flow.phase === "Needs you") && (
          <StatusDot tone={tones[flow.phase]} spin={flow.phase === "Working"} />
        )}
      <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
        {chat.time}
      </span>
    </button>
  );
}

export function InboxList({
  view,
  chats,
  selected,
  visit,
  archived,
  toggleArchive,
  searching,
}: {
  view: InboxView;
  chats: Chat[];
  selected: number;
  visit: (id: number) => void;
  archived: boolean;
  toggleArchive: () => void;
  searching: boolean;
}) {
  const [folded, setFolded] = useState<Group[]>([
    "Working",
    "Waiting",
    "Shelf",
  ]);

  const rows = visibleRows(chats, view, archived);

  function render(chat: Chat) {
    return (
      <Row
        key={chat.id}
        chat={chat}
        selected={selected === chat.id}
        view={view}
        open={() => visit(chat.id)}
      />
    );
  }

  return (
    <div className="pb-2" data-flow-list={view}>
      {view !== "Inbox" && (
        <button
          type="button"
          aria-pressed={archived}
          onClick={toggleArchive}
          className="op-feed-heading mb-1"
        >
          <Icon
            name={archived ? "ArrowLeft" : "Archive"}
            className="size-3.5"
          />
          {archived ? "Back to " + view.toLowerCase() : "Archived"}
          <span className="ml-auto">
            {visibleRows(chats, view, true).length}
          </span>
        </button>
      )}
      {!rows.length && (
        <p className="p-3 text-center text-sm text-muted-foreground">
          {searching
            ? "No matches"
            : archived
              ? "Nothing archived"
              : "Nothing here yet"}
        </p>
      )}
      {view !== "Inbox"
        ? rows.map(render)
        : inboxGroups(rows).map(({ label, rows: items }) => {
            const open = searching || !folded.includes(label);
            const unread = items.filter((row) => row.flow?.unread).length;

            return (
              <section key={label} className="mb-0.5">
                <button
                  className="op-feed-heading"
                  type="button"
                  aria-expanded={open}
                  disabled={searching}
                  onClick={() =>
                    setFolded(
                      open
                        ? [...folded, label]
                        : folded.filter((item) => item !== label),
                    )
                  }
                >
                  {label}
                  <Icon
                    name="ChevronRight"
                    className={cn("size-3", open && "rotate-90")}
                  />
                  <span className="ml-auto inline-flex items-center gap-1.5">
                    {label === "Needs you" ? (
                      <span className="size-1.5 rounded-full bg-status-needs-you" />
                    ) : (
                      unread > 0 && (
                        <span className="text-[11px] font-medium text-success-foreground">
                          {unread} unread
                        </span>
                      )
                    )}
                    {items.length}
                  </span>
                </button>
                {open && items.map(render)}
              </section>
            );
          })}
    </div>
  );
}

export function FlowActions({
  chat,
  dispatch,
}: {
  chat: Chat;
  dispatch: (event: FlowEvent) => void;
}) {
  const flow = chat.flow!;

  if (!chat.prompt && !flow.messages.length && !chat.archived) return null;
  const running = flow.phase === "Working";
  const failed = flow.phase === "Failed";
  const needs = flow.phase === "Needs you";

  return (
    <div className="flex flex-col gap-3" data-flow-actions="">
      <div
        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        role="status"
      >
        <StatusDot
          tone={chat.archived ? "neutral" : tones[flow.phase]}
          spin={running && !chat.archived}
        />
        {chat.archived
          ? "Archived"
          : flow.shelf
            ? "On the shelf"
            : flow.phase === "Results"
              ? "Completed"
              : flow.phase}
        {flow.bot && <span>· Bot run</span>}
        {flow.finishAt && !chat.archived && (
          <span>· Simulating a response</span>
        )}
      </div>
      {chat.archived ? (
        <Button
          className="self-start"
          size="sm"
          onClick={() => dispatch("archive")}
        >
          Restore
        </Button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {needs && (
            <>
              <Button
                size="sm"
                onClick={() => dispatch({ send: "Yes, go ahead." })}
              >
                Yes, go ahead
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  dispatch({ send: "No, leave it as is.", decline: true })
                }
              >
                No, leave it as is
              </Button>
            </>
          )}
          {(failed || flow.phase === "Waiting") && (
            <Button size="sm" onClick={() => dispatch("resume")}>
              {failed ? "Retry" : "Resume"}
            </Button>
          )}
          {running && (
            <>
              <span className="text-xs text-muted-foreground">Simulate</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => dispatch("finish")}
              >
                Finish
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => dispatch("ask")}
              >
                Ask again
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => dispatch("wait")}
              >
                Wait
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => dispatch("fail")}
              >
                Fail
              </Button>
            </>
          )}
          {flow.phase === "Results" && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => dispatch("read")}
              >
                {flow.unread ? "Mark read" : "Mark unread"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => dispatch("shelf")}
              >
                {flow.shelf ? "Unshelve" : "Shelve"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => dispatch("archive")}
              >
                Archive
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
