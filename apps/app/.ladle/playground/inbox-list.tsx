import { Fragment, useEffect, useState } from "react";
import { Alert } from "@omnyo/shared-ui/alert";
import { QuestionPromptText } from "@omnyo/shared-ui/question-form";
import { ThreadStatusGlyph } from "@/components/thread/ThreadStatusGlyph";
import { ThreadActionsContextMenu } from "@/components/thread/ThreadActionsMenu";
import { threadListEntryActionTarget } from "@/lib/thread-actions/thread-action-target";
import { listEntry } from "./workspace-fixtures";
import "./inbox-list.css";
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
        {marks[project] ?? <Icon name="Folder" className="text-[#48484d]" />}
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
  child,
  expanded,
  toggle,
}: {
  chat: Chat;
  selected: boolean;
  open: () => void;
  view: InboxView;
  child?: "branch" | "last";
  expanded?: boolean;
  toggle?: () => void;
}) {
  const flow = chat.flow!;
  const unread = !!flow.unread;

  const state =
    flow.shelf && flow.phase !== "Needs you" && flow.phase !== "Failed"
      ? "Shelf"
      : flow.phase;

  const relation =
    chat.parent !== undefined
      ? chat.history
        ? "Earlier chat"
        : "Subchat"
      : undefined;

  const summary = !flow.bot && view === "Inbox";

  const title = [
    chat.title,
    chat.project,
    relation,
    flow.bot && "Bot",
    state,
    unread && "Unread",
    chat.time,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <ThreadActionsContextMenu
      thread={threadListEntryActionTarget(listEntry(chat))}
    >
      <div
        className="op-thread"
        data-child-of={child ? chat.parent : undefined}
        data-last={child === "last" || undefined}
        onKeyDown={(event) => {
          if (!toggle || !["ArrowLeft", "ArrowRight"].includes(event.key))
            return;
          event.preventDefault();
          event.stopPropagation();

          if ((event.key === "ArrowRight") !== expanded) toggle();
        }}
      >
        <button
          type="button"
          data-sidebar-thread-id={chat.id}
          data-status={state}
          data-unread={unread}
          data-history={chat.history}
          aria-current={selected ? "page" : undefined}
          aria-label={title}
          title={title}
          className="op-feed-row"
          onClick={open}
        >
          {child ? (
            <span
              title={relation}
              className="inline-flex shrink-0 text-muted-foreground"
            >
              <Icon
                name={chat.history ? "Clock" : "Bot"}
                className="size-3.5"
              />
            </span>
          ) : toggle ? (
            <span className="size-[18px] shrink-0" aria-hidden />
          ) : (
            <InboxMark project={chat.project} bot={flow.bot} />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-[7px]">
              <span
                data-thread-title=""
                className={cn(
                  "min-w-0 flex-1 truncate leading-[18px]",
                  child ? "text-[12.5px]" : "text-[13.5px]",
                  unread
                    ? "font-semibold"
                    : flow.bot
                      ? "font-medium"
                      : "font-normal",
                  chat.history &&
                    !unread &&
                    !selected &&
                    "text-muted-foreground",
                )}
              >
                {chat.title}
              </span>
              {unread && (
                <span
                  aria-label="Unread"
                  role="img"
                  className="size-1.5 shrink-0 rounded-full bg-success-foreground"
                />
              )}
              {!chat.archived && flow.phase === "Needs you" ? (
                <span className="op-question-mark">
                  <ThreadStatusGlyph
                    indicator="waiting-for-input"
                    size="compact"
                  />
                </span>
              ) : (
                !chat.archived &&
                flow.phase !== "Results" &&
                !(unread && flow.phase === "Working") && (
                  <StatusDot
                    tone={tones[flow.phase]}
                    spin={flow.phase === "Working"}
                  />
                )
              )}
              <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
                {chat.time}
              </span>
            </span>
            {summary && (
              <span className="block truncate text-[12px] leading-4 text-muted-foreground">
                {flow.summary}
              </span>
            )}
          </span>
        </button>
        {toggle && (
          <button
            type="button"
            className="op-family-toggle"
            aria-expanded={expanded}
            aria-label={
              (expanded ? "Collapse" : "Expand") +
              " related chats for " +
              chat.title
            }
            title={expanded ? "Collapse related chats" : "Expand related chats"}
            data-toggle-thread={chat.id}
            onClick={toggle}
          >
            <InboxMark project={chat.project} />
            <span className="op-family-cue">
              <Icon name="ChevronRight" className="size-3.5" aria-hidden />
            </span>
          </button>
        )}
      </div>
    </ThreadActionsContextMenu>
  );
}

function chatFamilies(rows: Chat[], matches: (row: Chat) => boolean) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const families = new Map<number, { head: Chat; children: Chat[] }>();

  for (const row of rows) {
    const head = row.parent === undefined ? row : (byId.get(row.parent) ?? row);

    const family: { head: Chat; children: Chat[] } = families.get(head.id) ?? {
      head,
      children: [],
    };

    if (row !== head && matches(row)) family.children.push(row);
    families.set(head.id, family);
  }

  return [...families.values()].filter(
    ({ head, children }) => matches(head) || children.length,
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
  query,
  filtered,
  onNew,
}: {
  view: InboxView;
  chats: Chat[];
  selected: number;
  visit: (id: number) => void;
  archived: boolean;
  toggleArchive: () => void;
  searching: boolean;
  query: string | null;
  filtered?: boolean;
  onNew?: () => void;
}) {
  const [folded, setFolded] = useState<Group[]>([
    "Working",
    "Waiting",
    "Shelf",
  ]);

  const [collapsed, setCollapsed] = useState<number[]>([]);
  const [hiddenMatches, setHiddenMatches] = useState<number[]>([]);
  const needle = query?.trim().toLowerCase() ?? "";
  const matches = (row: Chat) => row.title.toLowerCase().includes(needle);

  const candidates = visibleRows(chats, view, archived).filter(
    (row) =>
      view !== "Inbox" ||
      row.parent === undefined ||
      row.flow?.unread ||
      row.flow?.phase === "Needs you" ||
      row.flow?.phase === "Failed",
  );

  const rows = candidates.filter(matches);
  const families = view === "Chats" ? chatFamilies(candidates, matches) : [];
  const selectedParent = chats.find((row) => row.id === selected)?.parent;

  useEffect(() => setHiddenMatches([]), [needle]);
  useEffect(() => {
    if (selectedParent !== undefined && view === "Chats" && !searching) {
      setCollapsed((ids) => ids.filter((id) => id !== selectedParent));
    }
  }, [selected, selectedParent, view, searching]);

  function render(chat: Chat, child?: "branch" | "last", hasChildren = false) {
    const hidden = searching ? hiddenMatches : collapsed;
    const setHidden = searching ? setHiddenMatches : setCollapsed;
    const expanded = !hidden.includes(chat.id);

    return (
      <Row
        key={chat.id}
        chat={chat}
        selected={selected === chat.id}
        view={view}
        open={() => visit(chat.id)}
        child={child}
        expanded={expanded}
        toggle={
          hasChildren
            ? () =>
                setHidden(
                  expanded
                    ? [...hidden, chat.id]
                    : hidden.filter((id) => id !== chat.id),
                )
            : undefined
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-col" data-flow-list={view}>
      {view !== "Inbox" && (
        <div className="mb-1 shrink-0">
          <button
            type="button"
            aria-pressed={archived}
            onClick={toggleArchive}
            className="op-feed-heading"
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
        </div>
      )}
      <div className="min-h-0 overflow-y-auto overscroll-contain pb-2">
        {!rows.length && (
          <div className="p-3 text-center text-sm text-muted-foreground">
            {searching
              ? "No matches"
              : archived
                ? "Nothing archived"
                : view === "Chats"
                  ? filtered
                    ? "No chats in this project"
                    : "No chats yet"
                  : "Nothing here yet"}
            {!searching && !archived && view === "Chats" && onNew && (
              <div className="mt-2">
                <Button size="sm" onClick={onNew}>
                  <Icon name="MessageSquarePlus" /> Start a chat
                </Button>
              </div>
            )}
          </div>
        )}
        {view === "Chats"
          ? families.map(({ head, children }) => (
              <Fragment key={head.id}>
                {render(head, undefined, children.length > 0)}
                {!(searching ? hiddenMatches : collapsed).includes(head.id) &&
                  children.map((child, index) =>
                    render(
                      child,
                      index === children.length - 1 ? "last" : "branch",
                    ),
                  )}
              </Fragment>
            ))
          : view === "Bots"
            ? rows.map((chat) => render(chat))
            : inboxGroups(rows).map(({ label, rows: items }) => {
                const open = searching || !folded.includes(label);
                const unread = items.filter((row) => row.flow?.unread).length;

                return (
                  <section key={label} className="mb-0.5">
                    <button
                      className="op-feed-heading"
                      data-needs-you={label === "Needs you" || undefined}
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
                        {unread > 0 && (
                          <span className="text-[11px] font-medium text-success-foreground">
                            {unread} unread
                          </span>
                        )}
                        <span className="op-group-count">{items.length}</span>
                      </span>
                    </button>
                    {open && items.map((chat) => render(chat))}
                  </section>
                );
              })}
      </div>
    </div>
  );
}

type FlowActionProps = {
  chat: Chat;
  dispatch: (event: FlowEvent) => void;
  sidebar: React.ReactNode;
};

function BlockingQuestion({ chat, dispatch, sidebar }: FlowActionProps) {
  const flow = chat.flow!;

  return (
    <Alert
      data-flow-actions=""
      data-blocking-question=""
      className="op-question"
      role="region"
      aria-label="Needs you"
      variant="warning"
    >
      <div className="op-question-heading">
        {sidebar}
        <Icon name="CircleQuestion" aria-hidden="true" />
        Needs you
        <span>{flow.bot ? "Bot paused" : "Chat paused"}</span>
      </div>
      <div className="op-question-text" aria-live="polite" aria-atomic="true">
        <QuestionPromptText
          size="comfortable"
          as="h2"
          question={{
            id: String(chat.id),
            prompt: flow.summary,
            shortLabel: "Needs you",
            multiSelect: false,
            allowFreeText: true,
            options: [],
          }}
        />
      </div>
      <div className="op-question-options">
        <Button
          type="button"
          onClick={() => dispatch({ send: "Yes, go ahead.", quickReply: true })}
        >
          <Icon name="Check" aria-hidden="true" />
          Yes, go ahead
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            dispatch({
              send: "No, leave it as is.",
              decline: true,
              quickReply: true,
            })
          }
        >
          No, leave it as is
        </Button>
      </div>
    </Alert>
  );
}

export function FlowActions(props: FlowActionProps) {
  const { chat, dispatch, sidebar } = props;
  const flow = chat.flow!;

  if (!chat.archived && flow.phase === "Needs you")
    return <BlockingQuestion {...props} />;

  if (!chat.prompt && !flow.messages.length && !chat.archived) return sidebar;

  return (
    <>
      {sidebar}
      <FlowStatus chat={chat} dispatch={dispatch} />
    </>
  );
}

function FlowStatus({
  chat,
  dispatch,
}: Pick<FlowActionProps, "chat" | "dispatch">) {
  const flow = chat.flow!;
  const running = flow.phase === "Working";
  const failed = flow.phase === "Failed";

  return (
    <div
      className="flex flex-col gap-3"
      data-flow-actions=""
      data-flow-status={chat.archived ? "Archived" : flow.phase}
    >
      <div
        className={
          running && !chat.archived && !flow.shelf
            ? "sr-only"
            : "flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        }
        role="status"
      >
        <StatusDot
          tone={chat.archived ? "neutral" : tones[flow.phase]}
          spin={running && !chat.archived}
        />
        {chat.archived
          ? "Archived"
          : flow.shelf && !failed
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
