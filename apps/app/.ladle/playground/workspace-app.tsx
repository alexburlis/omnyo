import { ThreadSurfaceOverridesContext } from "@/lib/thread-actions/thread-surface-overrides";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { AppRoutes } from "@/App";
import {
  useSidebarScopedProject,
  useSetSidebarScope,
} from "@/components/sidebar/sidebarScope";
import { useRouteState } from "@/hooks/useRouteState";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";
import {
  SidebarOverridesContext,
  type SidebarOverrides,
} from "@/components/sidebar/SidebarOverrides";
import { type ThreadRef } from "@/lib/thread-actions/thread-actions-context";
import { SidebarResizeContext } from "@/components/sidebar/SidebarChrome";
import {
  SidebarTrigger,
  useIsSidebarCompactViewport,
  useCloseMobileSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@omnyo/shared-ui/button";
import { SearchField } from "@omnyo/shared-ui/search-field";
import { SampleApp } from "./current-app";
import {
  WorkspaceFixtures,
  projectId,
  workspaceId,
  workspacePath,
} from "./workspace-fixtures";
import {
  type Chat,
  type FlowEvent,
  type Setup,
  workspaceChats,
  inboxProjects,
  initialWorkspaceChat,
  startConversation,
  advance,
} from "./inbox";
import { useSettingsQuestions } from "./workspace-decision";
import { InboxList, FlowActions } from "./inbox-list";
import { NewChat } from "./new-chat";
import { Reply } from "./reply";
import "./rail-overrides.css";
import "./workspace.css";

const all = "All projects";

const spaces = { agents: "Chats", inbox: "Inbox", bots: "Bots" } as const;

type Space = keyof typeof spaces;

type ExampleProps = {
  example: string;
  replay: number;
  glanceToggle: number;
  sidebarToggle: number;
};

export default function WorkspaceApp(props: ExampleProps) {
  const [rows] = useState(() => workspaceChats(props.example));
  const first = initialWorkspaceChat(rows, props.example);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add("omnyo-app-shell-root");
    document.body.classList.add("omnyo-app-shell");

    return () => {
      root.classList.remove("omnyo-app-shell-root");
      document.body.classList.remove("omnyo-app-shell");
    };
  }, []);

  return (
    <SampleApp route={first ? workspacePath(first) : "/"}>
      <Workspace {...props} initial={rows} />
    </SampleApp>
  );
}

function MobileSidebar() {
  const compact = useIsSidebarCompactViewport();

  return compact ? (
    <SidebarTrigger aria-label="Open sidebar" className="shrink-0" />
  ) : null;
}

function NarrowWidth() {
  const resize = useContext(SidebarResizeContext);
  const started = useRef(false);
  useLayoutEffect(() => {
    if (!resize || started.current) return;
    started.current = true;
    resize.setWidth(280);
  }, [resize]);

  return null;
}

function ConversationList({
  children,
  visit,
  ...props
}: ComponentProps<typeof InboxList> & { children?: ReactNode }) {
  const close = useCloseMobileSidebar();

  return (
    <>
      {children}
      <InboxList
        {...props}
        visit={(id) => {
          close();
          visit(id);
        }}
      />
    </>
  );
}

function Workspace({
  example,
  replay,
  sidebarToggle,
  glanceToggle,
  initial,
}: ExampleProps & { initial: Chat[] }) {
  const commands = useAppCommandRunner();
  const { threadId } = useRouteState();
  const navigate = useNavigate();
  const location = useLocation();
  const [threads, setThreads] = useState(initial);
  const scoped = useSidebarScopedProject();

  const scope = scoped
    ? scoped.id === projectId("No project")
      ? "No project"
      : scoped.name
    : all;

  const setScope = useSetSidebarScope();
  const [archiveView, setArchiveView] = useState<string | null>(null);
  const [query, search] = useState<string | null>(null);
  const first = initialWorkspaceChat(initial, example);

  const [space, setSpace] = useState<Space>(
    first?.id === 2 || !first ? "agents" : "inbox",
  );

  const feed = spaces[space];
  const active = threads.find((row) => workspaceId(row) === threadId);
  const selected = active?.id ?? -1;
  const last = useRef(first?.id);
  const editor = useRef<HTMLTextAreaElement>(null);
  const currentProject = scope === all ? (active?.project ?? "Omnyo") : scope;

  const toggleSidebar = useEffectEvent(() =>
    commands.dispatch("sidebar.toggle", document.body),
  );

  useEffect(() => {
    if (sidebarToggle) toggleSidebar();
  }, [sidebarToggle]);
  useEffect(() => {
    if (glanceToggle)
      document
        .querySelector<HTMLButtonElement>('[data-summary="Glance"]')
        ?.click();
  }, [glanceToggle]);
  useEffect(() => {
    if (!replay) return;

    const trigger = document.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-project-switcher"]',
    );

    trigger?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  }, [replay]);
  useLayoutEffect(() => {
    if (selected < 0) return;
    last.current = selected;
    setThreads((rows) =>
      rows.some((row) => row.id === selected && row.flow?.unread)
        ? rows.map((row) =>
            row.id === selected && row.flow
              ? { ...row, flow: { ...row.flow, unread: false } }
              : row,
          )
        : rows,
    );
  }, [selected]);

  function open(chat: Chat) {
    if (location.pathname !== workspacePath(chat))
      void navigate(workspacePath(chat));
  }

  function openSpace(next: Space) {
    setSpace(next);

    if (!active) {
      const previous = threads.find((row) => row.id === last.current);

      if (previous) open(previous);
      else void navigate("/");
    }
  }

  const [creating, setCreating] = useState(example === "new-chat");
  const previousFocus = useRef<HTMLElement | null>(null);

  const [notice, setNotice] = useState<{
    kind: "confirm" | "undo" | "loading" | "failed";
    id: number;
  } | null>(null);

  const [loadSimulated, setLoadSimulated] = useState(false);
  const noticeChat = threads.find((chat) => chat.id === notice?.id);

  const childCount = (id: number) =>
    threads.filter((row) => row.parent === id && !row.archived).length;

  function launch() {
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setNotice(null);

    setCreating(true);
  }

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      creating ||
      event.isComposing ||
      event.defaultPrevented ||
      event.repeat ||
      event.altKey ||
      event.key.toLowerCase() !== "n"
    )
      return;

    if (
      document.querySelector(
        '[role="dialog"]:not([inert]):not([aria-hidden="true"]):not([data-state="closed"]),[role="menu"]:not([inert])',
      )
    )
      return;

    if (
      !event.metaKey &&
      !event.ctrlKey &&
      event.target instanceof HTMLElement &&
      event.target.closest("input,textarea,[contenteditable=true]")
    )
      return;
    event.preventDefault();
    launch();
  });

  useEffect(() => {
    const key = (e: KeyboardEvent) => shortcut(e);
    window.addEventListener("keydown", key);

    return () => window.removeEventListener("keydown", key);
  }, []);

  function create(text: string, setup: Setup) {
    const rows = startConversation(threads, text, setup, Date.now());
    setThreads(rows);
    setCreating(false);
    setArchiveView(null);
    search(null);
    setSpace("agents");

    if (scope !== all)
      setScope({ kind: "project", projectId: projectId(setup.project) });
    open(rows[0]!);
    requestAnimationFrame(() => editor.current?.focus());
  }

  function apply(id: number, event: FlowEvent) {
    const now = Date.now();
    setThreads((rows) => advance(rows, id, event, selected, now));
  }

  function act(id: number, event: FlowEvent) {
    if (event === "archive") {
      const closing = !threads.find((row) => row.id === id)?.archived;

      if (closing && childCount(id) > 0) {
        setNotice({ kind: "confirm", id });

        return;
      }

      setNotice(closing ? { kind: "undo", id } : null);
    }

    apply(id, event);
  }

  useEffect(() => {
    if (notice?.kind !== "undo") return;
    const t = setTimeout(() => setNotice(null), 6500);

    return () => clearTimeout(t);
  }, [notice]);

  function update(chat: Chat, patch: Partial<Chat>) {
    setThreads((current) =>
      current.map((row) => (row.id === chat.id ? { ...row, ...patch } : row)),
    );
  }

  const nextFinish = threads.reduce(
    (next, row) => Math.min(next, row.flow?.finishAt ?? Infinity),
    Infinity,
  );

  const finishDue = useEffectEvent(() => {
    const now = Date.now();
    setThreads((current) =>
      current.reduce(
        (rows, row) =>
          row.flow?.finishAt && row.flow.finishAt <= now
            ? advance(rows, row.id, "finish", selected, now)
            : rows,
        current,
      ),
    );
  });

  useEffect(() => {
    if (!Number.isFinite(nextFinish)) return;

    const timer = window.setTimeout(
      finishDue,
      Math.max(0, nextFinish - Date.now()) + 1,
    );

    return () => window.clearTimeout(timer);
  }, [nextFinish]);

  const commitSelection = useEffectEvent((id: number) => {
    const chat = threads.find((row) => row.id === id);

    if (chat) open(chat);
    setNotice(null);
  });

  useEffect(() => {
    if (notice?.kind !== "loading") return;
    const timer = setTimeout(() => commitSelection(notice.id), 1400);

    return () => clearTimeout(timer);
  }, [notice]);

  function visit(id: number) {
    if (
      !loadSimulated &&
      selected !== id &&
      (example === "slow" || example === "load-error")
    ) {
      setLoadSimulated(true);
      setNotice({ kind: example === "slow" ? "loading" : "failed", id });

      return;
    }

    setNotice(null);
    const chat = threads.find((row) => row.id === id);

    if (chat) open(chat);
  }

  function action(thread: ThreadRef, event: FlowEvent) {
    const row = threads.find((item) => workspaceId(item) === thread.id);

    if (row) act(row.id, event);
  }

  const sidebar: SidebarOverrides = {
    space,
    openSpace,
    onScopeChange: () => search(null),
    newChat: launch,
    search: () => search((value) => (value === null ? "" : null)),
    list: (
      <ConversationList
        view={feed}
        chats={threads.filter((row) => scope === all || row.project === scope)}
        selected={selected}
        visit={visit}
        archived={archiveView === feed}
        query={query}
        searching={Boolean(query?.trim())}
        toggleArchive={() => setArchiveView(archiveView === feed ? null : feed)}
        filtered={scope !== all}
        onNew={launch}
      >
        {example === "narrow" && <NarrowWidth />}
        {query !== null && (
          <div className="px-2.5 py-1">
            <SearchField
              surface="recessed"
              aria-label="Search chats"
              placeholder="Search chats"
              value={query}
              autoFocus
              onValueChange={search}
              clearOnEscape
              onKeyDown={(event) => {
                if (event.key === "Escape" && !query) {
                  event.stopPropagation();
                  search(null);
                }
              }}
            />
          </div>
        )}
      </ConversationList>
    ),
  };

  const settings = threads.find((row) => row.flow?.request === "choices");

  const questions = useSettingsQuestions(
    settings === active ? settings : undefined,
    (text) => {
      if (!settings) return;
      editor.current?.focus({ preventScroll: true });
      act(settings.id, { send: text, quickReply: true });
    },
  );

  const footer = (id: string) => {
    const chat = threads.find((row) => workspaceId(row) === id);

    if (!chat) return null;

    const dispatch = (event: FlowEvent) => {
      if (
        typeof event === "object" &&
        event.quickReply &&
        selected === chat.id &&
        document.activeElement?.matches(":focus-visible")
      ) {
        editor.current?.focus({ preventScroll: true });
      }

      act(chat.id, event);
    };

    return (
      <div className="op-reply-footer" data-workspace-footer="">
        {chat.id === selected && notice && noticeChat && !creating && (
          <div
            role="status"
            data-chat-notice=""
            className="flex flex-wrap items-center justify-center gap-2 border-b border-border bg-secondary px-3 py-1 text-xs"
          >
            {notice.kind === "confirm" ? (
              <>
                Archive this chat and {childCount(notice.id)} related chats?
                <Button
                  size="sm"
                  onClick={() => {
                    apply(notice.id, "archive");
                    setNotice({ ...notice, kind: "undo" });
                  }}
                >
                  Archive group
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setNotice(null)}
                >
                  Cancel
                </Button>
              </>
            ) : notice.kind === "undo" ? (
              <>
                Archived{" "}
                <span className="max-w-[40%] truncate">{noticeChat.title}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => act(notice.id, "archive")}
                >
                  Undo
                </Button>
              </>
            ) : notice.kind === "loading" ? (
              <>Opening {noticeChat.title}…</>
            ) : (
              <>
                Couldn’t open {noticeChat.title}.
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => visit(notice.id)}
                >
                  Retry
                </Button>
              </>
            )}
          </div>
        )}
        <div className="flex items-center gap-1">
          <FlowActions
            key={chat.id}
            chat={chat}
            questions={questions}
            openTarget={() => {
              if (chat.flow?.target) visit(chat.flow.target);
            }}
            focusReply={() => editor.current?.focus({ preventScroll: true })}
            onFormValue={(formValue) =>
              update(chat, { flow: { ...chat.flow!, formValue } })
            }
            dispatch={dispatch}
            sidebar={<MobileSidebar />}
          />
        </div>
        {!chat.archived && (
          <Reply
            key={chat.id}
            chat={chat}
            editor={chat.id === selected ? editor : undefined}
            update={(patch) => update(chat, patch)}
            dispatch={dispatch}
            scenario={example}
          />
        )}
      </div>
    );
  };

  return (
    <WorkspaceFixtures threads={threads}>
      <SidebarOverridesContext.Provider value={sidebar}>
        <ThreadSurfaceOverridesContext.Provider
          value={{
            footer,
            archiveIcon: (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-4"
              >
                <rect x="3" y="3" width="18" height="18" rx="5" />
                <path d="M12 6v9m-3-3 3 3 3-3M8 18h8" />
              </svg>
            ),
            menuAction: (id, key) => {
              const chat = threads.find((row) => workspaceId(row) === id);

              if (!chat) return;

              if (key === "omnyo--core/read") return () => act(chat.id, "read");

              if (key === "omnyo--core/shelve")
                return () => act(chat.id, "shelf");

              if (key === "omnyo--core/archive")
                return () => act(chat.id, "archive");

              if (key === "omnyo--core/pin")
                return () => update(chat, { pinned: !chat.pinned });
            },
            actions: {
              requestArchive: (thread) => action(thread, "archive"),
              unarchiveThread: (thread) => action(thread, "archive"),
              toggleRead: (thread) => action(thread, "read"),
              requestShelve: (thread) => action(thread, "shelf"),
            },
          }}
        >
          <AppRoutes />
        </ThreadSurfaceOverridesContext.Provider>
      </SidebarOverridesContext.Provider>
      <NewChat
        open={creating}
        project={currentProject}
        projects={inboxProjects}
        scenario={example}
        onCreate={create}
        onClose={() => {
          setCreating(false);
          requestAnimationFrame(() => {
            const origin = previousFocus.current;

            if (
              origin?.isConnected &&
              origin !== document.body &&
              !origin.closest("[inert]")
            )
              origin.focus();
            else editor.current?.focus();
          });
        }}
      />
    </WorkspaceFixtures>
  );
}
