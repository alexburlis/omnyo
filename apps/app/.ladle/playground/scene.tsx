import {
  useEffect,
  useEffectEvent,
  useRef,
  type ReactNode,
  type RefObject,
  useState,
} from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@omnyo/shared-ui/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@omnyo/shared-ui/hover-card";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  AppPicker,
  AppRail,
  ProjectBadge,
  useSceneNavigation,
} from "./navigation";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { SearchField } from "@omnyo/shared-ui/search-field";
import {
  SIDEBAR_ROW_BASE_CLASS,
  SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
  SIDEBAR_ROW_SELECTED_STATE_CLASS,
} from "@omnyo/shared-ui/sidebar-row-classes";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import { Switch } from "@omnyo/shared-ui/switch";
import {
  Sidebar,
  SidebarContent,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useIsSidebarCompactViewport,
  useIsSidebarShowing,
  useSidebarActions,
} from "@/components/ui/sidebar";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_HEADER_ICON_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { UserMessageBubble } from "@/components/thread/timeline/UserMessageBubble";
import { useBottomAnchoredScrollActions } from "@/components/ui/bottom-anchored-scroll-body";
import {
  PageShell,
  THREAD_TIMELINE_SHELL_PROPS,
} from "@/components/ui/page-shell";
import { CHROME_ROW_CLASS } from "@/lib/omnyo-desktop";
import "@/components/layout/AppPageHeader.css";
import { SceneComposer } from "./conversation-composer";
import type { Settings } from "./settings";
import atlasMap from "./atlas-map.svg?inline";
import "./scene.css";

type SceneProps = { settings: Settings; replay: number };

const all = "All projects";

const projects = ["Atlas", "Notebook", "Studio"];

type Chat = {
  id: number;
  project: string;
  title: string;
  time: string;
  tone: StatusTone;
  prompt: string;
  reply: string;
  pinned?: boolean;
  archived?: boolean;
  sent: string[];
  draft: string;
};

function sample(
  project: string,
  title: string,
  time: string,
  prompt: string,
  reply: string,
  tone: StatusTone = "success",
) {
  return { project, title, time, prompt, reply, tone, sent: [], draft: "" };
}

const chats: Chat[] = [
  {
    ...sample(
      "Atlas",
      "Map search shortcuts",
      "2m",
      "Make it faster to find a station without leaving the map.",
      "Press / to search from anywhere on the map. The search field opens with your three most recent stations.\n\nUse the arrow keys to preview a station. Enter centers the map and Escape returns to your original view.",
    ),
    pinned: true,
  },
  sample(
    "Atlas",
    "Offline map tiles",
    "9m",
    "Which tiles take the most space?",
    "I’m comparing the downtown tiles at each zoom level.",
    "active",
  ),
  sample(
    "Atlas",
    "Route colors",
    "34m",
    "Check the tram lines on both backgrounds.",
    "The two blue lines are hard to distinguish at street level. I’d give the express route a dashed stroke.",
  ),
  sample(
    "Atlas",
    "Weekend timetable",
    "1h",
    "Which weekend trips run past midnight?",
    "The last Green Line train reaches Central at 00:17. Should I include the Sunday night buses too?",
    "warning",
  ),
  {
    ...sample(
      "Notebook",
      "Keyboard navigation",
      "22m",
      "Can I move through notes without a mouse?",
      "Use J and K to move through the list. Return opens a note and Escape takes you back.",
    ),
    pinned: true,
  },
  sample(
    "Notebook",
    "Draft recovery",
    "3h",
    "What happens if I close a draft?",
    "When you reopen the note, the editor restores your draft and puts the cursor where you left it.",
  ),
  sample(
    "Studio",
    "Export presets",
    "4h",
    "Group exports by destination.",
    "I grouped the presets under Web, Print and Presentation.",
  ),
  sample(
    "Studio",
    "Type scale",
    "1d",
    "What size should captions use?",
    "Try 12 px with 16 px line height for short captions.",
  ),
  {
    ...sample(
      "Atlas",
      "Station icons",
      "2d",
      "Check the new station symbols.",
      "Transfer stations now use concentric circles.",
    ),
    archived: true,
  },
].map((chat, id) => ({ ...chat, id }));

function placement(settings: Settings) {
  return { sideOffset: settings.gap, collisionPadding: settings.edge };
}

export function Scene(props: SceneProps) {
  return (
    <SidebarProvider framed width="320px" className="h-dvh">
      <Workspace {...props} />
    </SidebarProvider>
  );
}

function Workspace({ settings, replay }: SceneProps) {
  const compact = useIsSidebarCompactViewport();
  const showing = useIsSidebarShowing();

  const { setOpen, openMobileSidebar, closeMobileSidebar } =
    useSidebarActions();

  const [menu, setMenu] = useState(false);
  const [threads, setThreads] = useState(chats);
  const navigation = useSceneNavigation(all);
  const { app, scope, selected, browsing, navigate } = navigation;
  const [query, search] = useState<string | null>(null);
  const [activity, setActivity] = useState(true);
  const active = threads.find((chat) => chat.id === selected);
  const editor = useRef<HTMLTextAreaElement>(null);

  const revealMenu = useEffectEvent(() => {
    if (compact) openMobileSidebar();
    else setOpen(true);
    navigation.browse(false);
    setMenu(false);
    const delay = menu ? (compact ? settings.sheet : settings.dismiss) + 32 : 0;

    return window.setTimeout(() => setMenu(true), delay);
  });

  useEffect(() => {
    if (replay === 0) return;
    const timer = revealMenu();

    return () => window.clearTimeout(timer);
  }, [replay]);

  if (!active) throw new Error("Missing sample chat");

  function update(chat: Chat, patch: Partial<Chat>) {
    setThreads((current) =>
      current.map((row) => (row.id === chat.id ? { ...row, ...patch } : row)),
    );
  }

  function visit(id: number) {
    navigate({ selected: id, app: "Chats" });

    if (compact) closeMobileSidebar();
  }

  function filter(project: string) {
    navigate({ scope: project });
    search(null);
  }

  const currentProject = scope === all ? active.project : scope;

  function newChat(source?: Chat) {
    const id = threads.length;

    const project = source?.project ?? currentProject;

    const draft = source
      ? "Continue working on “" + source.title + "” in " + project + ". "
      : "";

    setThreads([
      { ...sample(project, "New chat", "now", "", "", "neutral"), id, draft },
      ...threads,
    ]);
    search(null);
    visit(id);
    requestAnimationFrame(() => editor.current?.focus());
  }

  const matching = threads.filter(
    (chat) =>
      (scope === all || scope === chat.project) &&
      chat.title.toLowerCase().includes(query?.trim().toLowerCase() ?? ""),
  );

  const open = matching.filter((chat) => !chat.archived);

  const groups = [
    {
      label: "Needs you",
      rows: open.filter((chat) => chat.tone === "warning"),
    },
    { label: "Working", rows: open.filter((chat) => chat.tone === "active") },
    {
      label: "Pinned",
      rows: open.filter(
        (chat) =>
          chat.pinned && chat.tone !== "active" && chat.tone !== "warning",
      ),
    },
    {
      label: "Open",
      rows: open.filter(
        (chat) =>
          !chat.pinned && chat.tone !== "active" && chat.tone !== "warning",
      ),
    },
    { label: "Archive", rows: matching.filter((chat) => chat.archived) },
  ];

  const related = {
    Bots: { label: "Automations", ids: [1, 5] },
    Team: { label: "Team chats", ids: [3, 4, 6] },
    Tasks: { label: "Tasks", ids: [0, 1, 5, 6] },
    Canvas: { label: "Boards", ids: [2, 4, 7] },
    GitHub: { label: "Pull requests", ids: [0, 5, 6] },
  };

  const sections =
    app === "Chats"
      ? groups
      : app === "Inbox"
        ? groups.filter((group) => group.label === "Needs you")
        : [
            {
              label: related[app].label,
              rows: open.filter((chat) => related[app].ids.includes(chat.id)),
            },
          ];

  const rail = <AppRail navigation={navigation} />;

  const searchButton = (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Search"
      aria-pressed={query !== null}
      className={
        compact
          ? "size-11 rounded-[14px] bg-(--rail-track)"
          : "size-[30px] shrink-0 rounded-[8px] text-subtle-foreground pointer-coarse:size-9"
      }
      onClick={() => search(query === null ? "" : null)}
    >
      <Icon name="Search" aria-hidden />
    </Button>
  );

  const newButton = app === "Chats" && (
    <Button
      size={compact ? "default" : "icon"}
      aria-label="New chat"
      className={
        compact
          ? "h-11 flex-1 gap-2 rounded-[14px] text-[15.5px] font-[650]"
          : "ml-1 size-[30px] shrink-0 rounded-[8px] pointer-coarse:size-9"
      }
      onClick={() => newChat()}
    >
      <Icon name="MessageSquarePlus" aria-hidden />
      {compact && "New chat"}
    </Button>
  );

  const activitySwitch = (
    <label className="ml-auto flex items-center gap-2 pr-2 text-xs text-muted-foreground">
      Show activity
      <Switch
        aria-label="Show activity"
        checked={activity}
        onCheckedChange={setActivity}
      />
    </label>
  );

  return (
    <>
      <Sidebar>
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col group-data-[framed]/sidebar-wrapper:pt-(--omnyo-window-frame-lip)",
            !compact && "omnyo-lit-sidebar",
          )}
        >
          {!compact && rail}
          {browsing && <AppPicker navigation={navigation} />}
          <div
            hidden={browsing}
            className={cn(
              "min-h-0 flex-1",
              compact
                ? "grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)]"
                : "flex flex-col",
            )}
          >
            <div
              className={cn(
                "flex shrink-0 items-center gap-0.5 pl-2.5",
                compact ? "h-[52px]" : "h-9 pr-2.5 pb-0.5 pointer-coarse:h-11",
              )}
            >
              <DropdownMenu open={showing && menu} onOpenChange={setMenu}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-scene-projects=""
                    aria-label={"Switch project, " + scope}
                    className={cn(
                      "mr-auto flex min-w-0 items-center rounded-[8px] px-1.5 text-left font-[650] text-sidebar-foreground hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                      compact
                        ? "h-11 gap-2 text-[21px] tracking-[-0.015em]"
                        : "h-[30px] gap-1.5 text-sm pointer-coarse:h-9",
                    )}
                  >
                    {scope !== all && <ProjectBadge project={scope} />}
                    <span className="truncate">{scope}</span>
                    <Icon
                      name="ChevronDown"
                      className="size-3.5 text-muted-foreground"
                    />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  size="picker"
                  align="start"
                  mobileTitle="Projects"
                  aria-label="Projects"
                  {...placement(settings)}
                >
                  <DropdownMenuItem onSelect={() => filter(all)}>
                    <Icon name="Home" />
                    <span className="flex-1">{all}</span>
                    {scope === all && <Icon name="Check" />}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {projects.map((project) => (
                    <DropdownMenuItem
                      key={project}
                      onSelect={() => filter(project)}
                    >
                      <ProjectBadge project={project} />
                      <span className="flex-1">{project}</span>
                      {scope === project && <Icon name="Check" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              {compact ? (
                <SidebarTrigger aria-label="Hide sidebar" />
              ) : (
                <>
                  {searchButton}
                  {newButton}
                </>
              )}
            </div>
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col",
                compact && "col-span-2 row-start-2",
              )}
            >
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
              <SidebarContent className="gap-0 px-1.5">
                <div className="ctf">
                  {sections.map(
                    ({ label, rows }) =>
                      rows.length > 0 && (
                        <Collapsible
                          key={label}
                          defaultOpen={label !== "Archive"}
                        >
                          <h3 className="ctf-heading">
                            <CollapsibleTrigger className="ctf-shelf-toggle">
                              <span className="ctf-heading-label">{label}</span>
                              <Icon
                                name="ChevronRight"
                                aria-hidden
                                className="ctf-shelf-chevron"
                              />
                              <span className="ctf-heading-count">
                                {rows.length}
                              </span>
                            </CollapsibleTrigger>
                          </h3>
                          <CollapsibleContent>
                            {rows.map((chat) => (
                              <ContextMenu key={chat.id}>
                                <ContextMenuTrigger asChild>
                                  <button
                                    type="button"
                                    data-sidebar-thread-id={chat.id}
                                    aria-label={chat.title}
                                    aria-current={
                                      chat === active ? "page" : undefined
                                    }
                                    className={cn(
                                      SIDEBAR_ROW_BASE_CLASS,
                                      chat === active
                                        ? SIDEBAR_ROW_SELECTED_STATE_CLASS
                                        : SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
                                      "min-h-[30px] py-1.5 pr-2 pl-2.5 text-left max-md:min-h-10",
                                    )}
                                    onClick={() => visit(chat.id)}
                                  >
                                    {scope === all && (
                                      <span className="ctf-row-project">
                                        <ProjectBadge project={chat.project} />
                                        {activity && chat.tone === "active" && (
                                          <span
                                            aria-hidden
                                            className="ctf-orbit"
                                          />
                                        )}
                                      </span>
                                    )}
                                    {activity && scope !== all && (
                                      <StatusDot
                                        tone={chat.tone}
                                        className="mx-0.5"
                                      />
                                    )}
                                    <span className="ctf-title">
                                      {chat.title}
                                    </span>
                                    {chat.pinned && (
                                      <Icon
                                        name="Pin"
                                        className="size-3 text-muted-foreground"
                                      />
                                    )}
                                    <span
                                      data-sidebar-thread-trailing-indicator=""
                                      className="text-caption text-subtle-foreground"
                                    >
                                      {chat.time}
                                    </span>
                                  </button>
                                </ContextMenuTrigger>
                                <ContextMenuContent
                                  aria-label="Chat actions"
                                  collisionPadding={settings.edge}
                                >
                                  <ContextMenuItem
                                    onSelect={() => visit(chat.id)}
                                  >
                                    <Icon name="MessageSquare" />
                                    Open chat
                                  </ContextMenuItem>
                                  <ContextMenuItem
                                    onSelect={() =>
                                      update(chat, { pinned: !chat.pinned })
                                    }
                                  >
                                    <Icon
                                      name={chat.pinned ? "PinOff" : "Pin"}
                                    />
                                    {chat.pinned ? "Unpin" : "Pin"} chat
                                  </ContextMenuItem>
                                  <ContextMenuItem
                                    onSelect={() => {
                                      navigate({
                                        app: "Chats",
                                        scope: chat.project,
                                      });
                                      search(null);
                                    }}
                                  >
                                    <Icon name="Folder" />
                                    Show all chats in {chat.project}
                                  </ContextMenuItem>
                                  <ContextMenuItem
                                    onSelect={() => newChat(chat)}
                                  >
                                    <Icon name="MessageSquarePlus" />
                                    Start a new chat in {chat.project} about “
                                    {chat.title}”
                                  </ContextMenuItem>
                                  <ContextMenuSeparator />
                                  <ContextMenuItem
                                    onSelect={() =>
                                      update(chat, { archived: !chat.archived })
                                    }
                                  >
                                    <Icon
                                      name={
                                        chat.archived
                                          ? "ArchiveRestore"
                                          : "Archive"
                                      }
                                    />
                                    {chat.archived ? "Restore" : "Archive"} chat
                                  </ContextMenuItem>
                                </ContextMenuContent>
                              </ContextMenu>
                            ))}
                          </CollapsibleContent>
                        </Collapsible>
                      ),
                  )}
                  {sections.every(({ rows }) => !rows.length) && (
                    <p className="p-3 text-center text-sm text-muted-foreground">
                      No chats found
                    </p>
                  )}
                </div>
              </SidebarContent>
            </div>
            <div
              className={
                compact
                  ? "col-start-2 row-start-1 flex items-center pr-2"
                  : "sidebar-tray flex shrink-0 items-center gap-0.5"
              }
            >
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Profile"
                    className="size-9 rounded-full"
                  >
                    <span className="rail-avatar grid size-[30px] place-items-center rounded-full border border-border-seam text-[9.5px] font-[650]">
                      JD
                    </span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  className="op-panel-padding w-64 text-sm"
                  align="start"
                  side="top"
                  mobileTitle="Profile"
                  aria-label="Profile"
                  {...placement(settings)}
                >
                  <strong>Jamie Davis</strong>
                  <p className="mt-1 text-muted-foreground">
                    Personal workspace
                  </p>
                  <p className="mt-3 flex items-center gap-2">
                    <Icon name="Laptop" /> MacBook Pro
                  </p>
                  {compact && <div className="mt-3">{activitySwitch}</div>}
                </PopoverContent>
              </Popover>
              {!compact && activitySwitch}
            </div>
          </div>
          {compact && (
            <div className="shrink-0 border-t border-border-seam bg-surface-recessed">
              {!browsing && (
                <div className="flex gap-2 px-3 pt-2 pb-1.5">
                  {searchButton}
                  {newButton}
                </div>
              )}
              {rail}
            </div>
          )}
        </div>
      </Sidebar>
      <SidebarInset>
        <Conversation
          key={active.id}
          chat={active}
          activity={activity}
          settings={settings}
          editor={editor}
          update={(patch) => update(active, patch)}
        />
      </SidebarInset>
    </>
  );
}

function SceneTranscript({
  term,
  sent,
  children,
}: {
  term: string;
  sent: number;
  children: ReactNode;
}) {
  const anchor = useBottomAnchoredScrollActions();
  const transcript = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = transcript.current;

    if (!anchor || !list) return;

    if (term) {
      const match = list.querySelector("mark");

      if (match)
        anchor.scrollElementIntoView({
          element: match,
          options: { block: "center" },
        });

      return;
    }

    const map = list.querySelector<HTMLElement>("[data-atlas-map]");

    if (!sent && map) {
      anchor.scrollElementIntoView({ element: map, options: { block: "end" } });
    } else {
      anchor.scrollToBottom();
    }
  }, [anchor, term, sent]);

  return (
    <div
      ref={transcript}
      className="flex min-w-0 flex-1 flex-col gap-4 text-prose wrap-anywhere"
    >
      {children}
    </div>
  );
}

function Conversation({
  chat,
  activity,
  settings,
  editor,
  update,
}: {
  chat: Chat;
  activity: boolean;
  settings: Settings;
  editor: RefObject<HTMLTextAreaElement | null>;
  update: (patch: Partial<Chat>) => void;
}) {
  const compact = useIsSidebarCompactViewport();
  const showing = useIsSidebarShowing();
  const [find, setFind] = useState<string | null>(null);
  const [model, setModel] = useState("Codex");
  const term = find?.trim() ?? "";

  function highlight(text: string) {
    if (!term) return text;
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    return text
      .split(new RegExp("(" + literal + ")", "gi"))
      .map((s, index) => (index % 2 ? <mark key={index}>{s}</mark> : s));
  }

  function bubble(text: string) {
    return (
      <UserMessageBubble label={null} actions={null}>
        <p className="whitespace-pre-wrap">{highlight(text)}</p>
      </UserMessageBubble>
    );
  }

  function send() {
    const message = chat.draft.trim();

    if (!message) return;
    update({
      draft: "",
      sent: [...chat.sent, message],
      title:
        chat.prompt || chat.sent.length ? chat.title : message.slice(0, 45),
      time: "now",
    });
    setFind(null);
    editor.current?.focus();
  }

  const headerButton = cn(
    COARSE_POINTER_HEADER_ICON_BUTTON_CLASS,
    CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
  );

  const title = (
    <header
      data-app-page-header=""
      data-type-scale="chrome"
      data-dense-row={compact ? undefined : ""}
      data-compact-bottom-bar={compact ? "" : undefined}
      className={cn(
        CHROME_ROW_CLASS,
        "@container/page-header shrink-0 gap-1 px-4 select-none md:gap-2",
        compact ? "bg-background" : "chat-page-header",
      )}
    >
      {(compact || !showing) && <SidebarTrigger />}
      {find !== null ? (
        <>
          <SearchField
            aria-label="Find in chat"
            placeholder="Find in chat"
            value={find}
            onValueChange={setFind}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Escape") setFind(null);
            }}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close Find"
            onClick={() => setFind(null)}
          >
            <Icon name="X" />
          </Button>
        </>
      ) : (
        <>
          <span className="inline-flex min-w-0 max-w-[36%] items-center gap-1.5 text-xs text-muted-foreground">
            <Icon name="Folder" className="size-4 shrink-0" />
            {!compact && (
              <>
                <span className="truncate">{chat.project}</span>
                <span aria-hidden="true">/</span>
              </>
            )}
          </span>
          <h1 className="mr-auto min-w-0 truncate text-sm font-medium md:text-[13.5px] md:font-semibold">
            {chat.title}
          </h1>
          <Button
            variant="ghost"
            size="icon"
            className={headerButton}
            aria-label="Find in chat"
            onClick={() => setFind("")}
          >
            <Icon name="Search" />
          </Button>
          <div
            data-thread-header-pane-actions=""
            className="flex shrink-0 items-center gap-0.5"
          >
            {!compact && (
              <Button
                variant="ghost"
                size="icon"
                className={headerButton}
                aria-label={
                  chat.archived
                    ? "Restore current chat"
                    : "Archive current chat"
                }
                onClick={() => update({ archived: !chat.archived })}
              >
                <Icon name={chat.archived ? "ArchiveRestore" : "Archive"} />
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={headerButton}
                  aria-label="More chat actions"
                >
                  <Icon name="MoreHorizontal" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                size="wide"
                align="end"
                mobileTitle="Chat actions"
                {...placement(settings)}
              >
                <DropdownMenuItem
                  onSelect={() => update({ pinned: !chat.pinned })}
                >
                  <Icon name={chat.pinned ? "PinOff" : "Pin"} />
                  {chat.pinned ? "Unpin" : "Pin"} chat
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => update({ archived: !chat.archived })}
                >
                  <Icon name={chat.archived ? "ArchiveRestore" : "Archive"} />
                  {chat.archived ? "Restore" : "Archive"} chat
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </>
      )}
    </header>
  );

  return (
    <div
      data-chat-scroll-under={compact ? undefined : ""}
      className="flex min-h-0 flex-1 flex-col md:[--omnyo-app-chrome-row-height:var(--omnyo-dense-row-height)]"
    >
      {!compact && title}
      <PageShell
        {...THREAD_TIMELINE_SHELL_PROPS}
        scrollBehavior="bottom-anchor"
        scrollAreaClassName={cn(
          THREAD_TIMELINE_SHELL_PROPS.scrollAreaClassName,
          "op-transcript",
        )}
        maxWidthClassName="max-w-[var(--omnyo-chat-max-width,836px)]"
        footer={
          <SceneComposer
            chat={chat}
            activity={activity}
            editor={editor}
            onDraft={(draft) => update({ draft })}
            onSend={send}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  data-scene-model=""
                  size="sm"
                  variant="ghost"
                  className="h-7 min-w-0 gap-1.5 rounded-full bg-foreground/5 px-2.5 text-xs text-foreground/90 inset-ring inset-ring-foreground/5 hover:bg-foreground/10"
                >
                  <Icon name="Bot" />
                  {model}
                  <Icon name="ChevronDown" className="size-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                side="top"
                size="default"
                mobileTitle="Model"
                {...placement(settings)}
              >
                {["Codex", "Claude", "Gemini"].map((name) => (
                  <DropdownMenuItem key={name} onSelect={() => setModel(name)}>
                    {name}
                    {name === model && (
                      <Icon name="Check" className="ml-auto" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <HoverCard openDelay={settings.preview} closeDelay={settings.close}>
              <HoverCardTrigger asChild>
                <span
                  tabIndex={0}
                  data-scene-branch=""
                  className="flex min-w-0 items-center gap-1.5 rounded-full px-2 py-1 text-xs text-foreground/75 hover:bg-foreground/5"
                >
                  <Icon name="GitBranch" className="size-4 shrink-0" />
                  <span className="truncate">main</span>
                </span>
              </HoverCardTrigger>
              <HoverCardContent
                align="start"
                side="top"
                className="op-panel-padding text-sm"
                {...placement(settings)}
              >
                <strong>{chat.project} / main</strong>
                <p className="mt-1 text-muted-foreground">
                  Local checkout on MacBook Pro
                </p>
                <p className="mt-3 flex items-center gap-2">
                  <Icon name="GitCommit" /> Up to date with origin/main
                </p>
              </HoverCardContent>
            </HoverCard>
          </SceneComposer>
        }
      >
        <SceneTranscript term={term} sent={chat.sent.length}>
          {chat.id === 0 && (
            <>
              {bubble("How does station search work today?")}
              <p>
                {highlight(
                  "It lives in the route planner. Opening the planner covers the map, so you lose the street names you were using to get your bearings.",
                )}
              </p>
              <p>
                {highlight(
                  "I’d keep the map visible and put a small search field over it. That also leaves room for a keyboard shortcut.",
                )}
              </p>
            </>
          )}
          {chat.prompt && bubble(chat.prompt)}
          {activity && chat.id === 0 && (
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button
                  className="group -ml-2 text-muted-foreground"
                  size="sm"
                  variant="ghost"
                >
                  Worked for 1m 24s
                  <Icon
                    name="ChevronRight"
                    className="size-3 transition-transform group-data-[state=open]:rotate-90"
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="grid gap-1 border-l border-border pl-3 text-sm text-muted-foreground">
                  <span>Read MapView.tsx</span>
                  <span>Edited StationSearch.tsx</span>
                  <span>Ran keyboard navigation tests</span>
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
          {chat.reply && (
            <p className="whitespace-pre-line">
              {chat.id === 0 && !term
                ? chat.reply.split(/(Enter|Escape|\/)/).map((text, index) =>
                    index % 2 ? (
                      <kbd
                        className="rounded border border-border bg-secondary px-1 py-0.5 font-mono text-xs"
                        key={text}
                      >
                        {text}
                      </kbd>
                    ) : (
                      text
                    ),
                  )
                : highlight(chat.reply)}
            </p>
          )}
          {chat.id === 0 && (
            <div
              data-atlas-map=""
              className="relative min-h-80 flex-1 overflow-hidden rounded-xl border border-border"
            >
              <img
                src={atlasMap}
                alt="Atlas transit map with Central station selected"
                className="absolute inset-0 size-full object-cover"
              />
            </div>
          )}
          {chat.id === 0 && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <StatusDot tone="result" /> Keyboard checks passed
            </div>
          )}
          {!chat.prompt && !chat.sent.length && (
            <h2 className="m-auto text-lead font-semibold">
              What would you like to work on?
            </h2>
          )}
          {chat.sent.map((text, index) => (
            <div key={index}>{bubble(text)}</div>
          ))}
        </SceneTranscript>
      </PageShell>
      {compact && title}
    </div>
  );
}
