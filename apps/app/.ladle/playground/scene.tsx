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
  useIsMobileSidebarOpen,
  useIsSidebarCompactViewport,
  useIsSidebarShowing,
  useSidebarActions,
} from "@/components/ui/sidebar";
import {
  ToolbarScrollEdgeContext,
  useToolbarScrollEdge,
} from "@/components/layout/useToolbarScrollEdge";
import { AppPageHeader } from "@/components/layout/AppPageHeader";
import { CompactScrollTitle } from "@/components/thread/CompactScrollTitle";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_HEADER_ICON_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { UserMessageBubble } from "@/components/thread/timeline/UserMessageBubble";
import { useBottomAnchoredScrollActions } from "@/components/ui/bottom-anchored-scroll-body";
import {
  PageShell,
  THREAD_TIMELINE_SHELL_PROPS,
} from "@/components/ui/page-shell";
import "@/components/layout/AppPageHeader.css";
import { SceneComposer } from "./conversation-composer";
import { STRESS_SAMPLES, type ComposerSample, type Settings } from "./settings";
import { SceneAccount, SceneFooter, UsageDetails } from "./sidebar-footer";
import {
  additionalChats,
  branchName,
  childChats,
  draftText,
  glanceExample,
  history as transcriptHistory,
  longTitle,
  modelName,
  moreProjects,
  projectName,
  scenario,
} from "./scenarios";
import { ChatSpinner } from "../../../../standalone-plugins/chat-topics/components/chat-spinner";
import { subchatAriaLabel } from "../../../../standalone-plugins/chat-topics/lib/subchat-label";
import atlasMap from "./atlas-map.svg?inline";
import {
  advance,
  workspaceChats,
  startConversation,
  type Setup,
  inboxProjects,
  initialFlow,
  type Chat,
  type FlowEvent,
} from "./inbox";
import { InboxList, InboxMark, FlowActions } from "./inbox-list";
import { NewChat } from "./new-chat";
import { Recording, Reply } from "./reply";
import {
  ConversationOutline,
  createPositionStore,
} from "./conversation-outline";
import "./scene.css";

type SceneProps = {
  example?: string;
  composer: ComposerSample;
  compactLayout: boolean;
  settings: Settings;
  replay: number;
  glanceToggle: number;
  sidebarToggle: number;
};

const all = "All projects";

function SidebarMark({ tone }: { tone: StatusTone }) {
  if (tone !== "active") return <StatusDot tone={tone} />;

  return (
    <span className="ct-dot" data-dot="run">
      <ChatSpinner />
    </span>
  );
}

const defaultProjects = ["Atlas", "Notebook", "Studio"];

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

function scenarioChats(key: ComposerSample): Chat[] {
  const profile = scenario(key);
  const primary = { ...chats[0]! };

  if (profile.labels) {
    primary.project = projectName;
    primary.title = longTitle;
  }

  const example = glanceExample(key);

  if (example) {
    primary.title = "Station search after reconnecting";
    primary.prompt =
      "Check that the map keeps the selected station when the timetable reconnects. Try it on all three routes.";
    primary.reply =
      key === "review"
        ? "All three routes kept the selected station and zoom after reconnecting. The remaining check is a switch from Wi-Fi to cellular on a phone."
        : example.outcome + "\n\n" + example.evidence;

    if (key === "glance") primary.tone = "active";
  } else if (profile.history) {
    primary.prompt =
      "Give me the final status for the overnight routes. Can we restore search after a connection drop without losing the selected station or changing the platform?";
    primary.reply =
      "Search now recovers on all three routes. On the first attempt, the old response replaced the new selection after a network change. The client now checks which query is active before updating the map.\n\nThe remaining decision is how to rank stations that share a name.";
  }

  if (profile.draft) primary.draft = draftText;

  if (profile.question) primary.tone = "warning";
  else if (profile.busy) primary.tone = "active";

  const rows = [primary, ...chats.slice(1)];

  if (profile.busy) {
    additionalChats.forEach(({ project, title, prompt, reply }, index) => {
      rows.push({
        ...sample(
          project,
          title,
          index + 2 + "h",
          prompt,
          reply,
          index < 2 ? "active" : "success",
        ),
        id: rows.length,
      });
    });

    for (const { title, parent, prompt, reply } of childChats) {
      rows.push({
        ...sample(rows[parent]!.project, title, "1h", prompt, reply),
        parent,
        id: rows.length,
      });
    }
  }

  return rows;
}

function placement(settings: Settings) {
  return { sideOffset: settings.gap, collisionPadding: settings.edge };
}

export function Scene(props: SceneProps) {
  const [sidebarWidths, setSidebarWidths] = useState<Record<string, number>>(
    {},
  );

  const sample = props.example ?? "inbox";

  const width =
    props.composer === "inbox"
      ? (sidebarWidths[sample] ?? (sample === "narrow" ? 280 : 320))
      : 320;

  const resize = (value: number) =>
    setSidebarWidths((current) => ({
      ...current,
      [sample]: Math.min(420, Math.max(280, Math.round(value))),
    }));

  return (
    <SidebarProvider framed width={width + "px"} className="h-dvh">
      <Workspace
        key={
          Object.hasOwn(STRESS_SAMPLES, props.composer)
            ? props.composer + (props.example ?? "")
            : "basic"
        }
        {...props}
        sidebarWidth={width}
        resize={resize}
      />
    </SidebarProvider>
  );
}

function Workspace({
  sidebarWidth,
  resize,
  example = "",
  composer,
  compactLayout,
  settings,
  replay,
  glanceToggle,
  sidebarToggle,
}: SceneProps & { sidebarWidth: number; resize: (value: number) => void }) {
  const compact = useIsSidebarCompactViewport();
  const showing = useIsSidebarShowing();
  const openMobile = useIsMobileSidebarOpen();

  const { setOpen, openMobileSidebar, closeMobileSidebar } =
    useSidebarActions();

  const [menu, setMenu] = useState(false);
  const profile = scenario(composer);
  const inbox = composer === "inbox";

  const [threads, setThreads] = useState(() =>
    inbox ? workspaceChats(example) : scenarioChats(composer),
  );

  const [archiveView, setArchiveView] = useState<string | null>(null);

  const projects = inbox
    ? [
        ...inboxProjects,
        ...(threads.some((row) => row.project === "No project")
          ? ["No project"]
          : []),
      ]
    : profile.busy
      ? [...defaultProjects, ...moreProjects]
      : profile.labels
        ? [...defaultProjects, projectName]
        : defaultProjects;

  const [expanded, setExpanded] = useState<number[]>([]);
  const [footerItem, setFooterItem] = useState<string | null>(null);

  const account = (
    <PopoverTrigger asChild>
      <SceneAccount />
    </PopoverTrigger>
  );

  function markRead(id: number) {
    setThreads((current) =>
      current.map((row) =>
        row.id === id && row.flow?.unread
          ? { ...row, flow: { ...row.flow, unread: false } }
          : row,
      ),
    );
  }

  const navigation = useSceneNavigation(
    all,
    inbox
      ? {
          first: example === "first" ? -1 : example ? 2 : 1,
          start: example ? "Chats" : "Inbox",
          markRead,
        }
      : undefined,
  );

  const { app, scope, selected, browsing, navigate } = navigation;
  const [query, search] = useState<string | null>(null);
  const [activity, setActivity] = useState(true);
  const active = threads.find((chat) => chat.id === selected);
  const [positions] = useState(createPositionStore);
  const [creating, setCreating] = useState(false);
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

    if (compact) closeMobileSidebar();
    setCreating(true);
  }

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !inbox ||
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
    navigate({
      app: "Chats",
      selected: rows[0]!.id,
      scope: scope === all ? all : setup.project,
    });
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
  const editor = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const root = document.documentElement;

    if (!compact || inbox) {
      root.style.removeProperty("--omnyo-safe-area-top");
      root.style.removeProperty("--omnyo-effective-safe-bottom");

      return;
    }

    root.style.setProperty("--omnyo-safe-area-top", "44px");
    root.style.setProperty("--omnyo-effective-safe-bottom", "20px");

    return () => {
      root.style.removeProperty("--omnyo-safe-area-top");
      root.style.removeProperty("--omnyo-effective-safe-bottom");
    };
  }, [compact, inbox]);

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

  const toggleGlance = useEffectEvent((openOnly: boolean) => {
    const trigger = document.querySelector<HTMLButtonElement>(
      '[data-panel-toggle][aria-label="Glance"]',
    );

    if (!trigger || (openOnly && trigger.ariaExpanded === "true")) return;
    trigger.click();
  });

  useEffect(() => {
    if (glanceToggle !== 0) {
      // INVARIANT: The preset reconnects ResizeObserver before it can measure the starting height.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => toggleGlance(false));
      });

      return () => cancelAnimationFrame(frame);
    }

    if (composer !== "review") return;

    const frame = requestAnimationFrame(() => toggleGlance(true));

    return () => cancelAnimationFrame(frame);
  }, [composer, glanceToggle]);

  const toggleMobileSidebar = useEffectEvent(() => {
    if (!compact) return;

    if (openMobile) closeMobileSidebar();
    else openMobileSidebar();
  });

  useEffect(() => {
    if (sidebarToggle === 0) return;
    toggleMobileSidebar();
  }, [sidebarToggle]);

  function update(chat: Chat, patch: Partial<Chat>) {
    setThreads((current) =>
      current.map((row) => (row.id === chat.id ? { ...row, ...patch } : row)),
    );
  }

  function dispatch(event: FlowEvent) {
    act(selected, event);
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

  const feed =
    inbox && (app === "Inbox" || app === "Bots" || app === "Chats")
      ? app
      : null;

  const commitSelection = useEffectEvent((id: number) => {
    navigate({ selected: id, app: feed ?? "Chats" });
    setNotice(null);
  });

  useEffect(() => {
    if (notice?.kind !== "loading") return;
    const timer = setTimeout(() => commitSelection(notice.id), 1400);

    return () => clearTimeout(timer);
  }, [notice]);

  function visit(id: number) {
    if (compact) closeMobileSidebar();

    if (
      inbox &&
      !loadSimulated &&
      selected !== id &&
      (example === "slow" || example === "load-error")
    ) {
      setLoadSimulated(true);
      setNotice({ kind: example === "slow" ? "loading" : "failed", id });

      return;
    }

    setNotice(null);
    navigate({ selected: id, app: feed ?? "Chats" });
  }

  function filter(project: string) {
    navigate({ scope: project });
    search(null);
  }

  const currentProject = scope === all ? (active?.project ?? "Omnyo") : scope;

  function newChat(source?: Chat) {
    if (inbox) {
      launch();

      return;
    }

    const id = inbox ? threads.length + 1 : threads.length;
    setArchiveView(null);

    const project = source?.project ?? currentProject;

    const draft = source
      ? "Continue working on “" + source.title + "” in " + project + ". "
      : "";

    setThreads([
      {
        ...sample(project, "New chat", "now", "", "", "neutral"),
        id,
        draft,
        flow: inbox ? initialFlow("Results", "") : undefined,
      },
      ...threads,
    ]);
    search(null);
    visit(id);
    requestAnimationFrame(() => editor.current?.focus());
  }

  const searching = Boolean(query?.trim());
  const childrenById = new Map<number, Chat[]>();

  for (const row of threads) {
    if (row.parent === undefined || row.archived) continue;
    const siblings = childrenById.get(row.parent) ?? [];
    siblings.push(row);
    childrenById.set(row.parent, siblings);
  }

  const matching = threads.filter(
    (chat) =>
      (searching || chat.archived || chat.parent === undefined) &&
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

  const sections = feed
    ? []
    : app === "Chats"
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

  const newButton = (app === "Chats" || (inbox && app === "Inbox")) && (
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
          inert={creating}
          aria-hidden={creating || undefined}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col group-data-[framed]/sidebar-wrapper:pt-(--omnyo-window-frame-lip)",
            !compact && "omnyo-lit-sidebar",
          )}
        >
          <Popover
            open={showing && footerItem !== null}
            onOpenChange={(open) => setFooterItem(open ? "Profile" : null)}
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
                  compact
                    ? "h-[52px]"
                    : "h-9 pr-2.5 pb-0.5 pointer-coarse:h-11",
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
                      {scope !== all &&
                        (inbox ? (
                          <InboxMark project={scope} />
                        ) : (
                          <ProjectBadge project={scope} />
                        ))}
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
                        {inbox ? (
                          <InboxMark project={project} />
                        ) : (
                          <ProjectBadge project={project} />
                        )}
                        <span
                          className="min-w-0 flex-1 truncate"
                          title={project}
                        >
                          {project}
                        </span>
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
                  {feed && (
                    <InboxList
                      view={feed}
                      chats={threads.filter(
                        (row) => scope === all || row.project === scope,
                      )}
                      query={query}
                      onAction={act}
                      onNew={launch}
                      filtered={scope !== all}
                      selected={selected}
                      visit={visit}
                      archived={archiveView === feed}
                      toggleArchive={() =>
                        setArchiveView(archiveView === feed ? null : feed)
                      }
                      searching={searching}
                    />
                  )}
                  <div className="ctf">
                    {sections.map(
                      ({ label, rows }) =>
                        rows.length > 0 && (
                          <Collapsible
                            key={label}
                            defaultOpen={label !== "Archive"}
                          >
                            <h3 className="ctf-heading">
                              <CollapsibleTrigger className="op-feed-heading group">
                                <span className="truncate">{label}</span>
                                <Icon
                                  name="ChevronRight"
                                  aria-hidden
                                  className="size-3 shrink-0 group-aria-expanded:rotate-90"
                                />
                                <span className="ml-auto tabular-nums">
                                  {rows.length}
                                </span>
                              </CollapsibleTrigger>
                            </h3>
                            <CollapsibleContent>
                              {rows.map((chat) => {
                                const kids = searching
                                  ? []
                                  : (childrenById.get(chat.id) ?? []);

                                const openKids = expanded.includes(chat.id);

                                return (
                                  <div key={chat.id}>
                                    <div className="flex min-w-0 items-center">
                                      <ContextMenu>
                                        <ContextMenuTrigger asChild>
                                          <button
                                            type="button"
                                            data-sidebar-thread-id={chat.id}
                                            aria-label={chat.title}
                                            aria-current={
                                              chat === active
                                                ? "page"
                                                : undefined
                                            }
                                            className={cn(
                                              SIDEBAR_ROW_BASE_CLASS,
                                              chat === active
                                                ? SIDEBAR_ROW_SELECTED_STATE_CLASS
                                                : SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
                                              "min-h-[30px] min-w-0 flex-1 py-1.5 pr-2 pl-2.5 text-left max-md:min-h-10",
                                            )}
                                            onClick={() => visit(chat.id)}
                                          >
                                            {scope === all && (
                                              <span className="ctf-row-project">
                                                <ProjectBadge
                                                  project={chat.project}
                                                />
                                              </span>
                                            )}
                                            {activity && scope !== all && (
                                              <span className="mx-0.5 inline-flex">
                                                <SidebarMark tone={chat.tone} />
                                              </span>
                                            )}
                                            <span className="ctf-title">
                                              {chat.title}
                                            </span>
                                            {activity &&
                                              scope === all &&
                                              chat.tone === "active" && (
                                                <StatusDot tone="active" spin />
                                              )}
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
                                              update(chat, {
                                                pinned: !chat.pinned,
                                              })
                                            }
                                          >
                                            <Icon
                                              name={
                                                chat.pinned ? "PinOff" : "Pin"
                                              }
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
                                            Start a new chat in {
                                              chat.project
                                            }{" "}
                                            about “{chat.title}”
                                          </ContextMenuItem>
                                          <ContextMenuSeparator />
                                          <ContextMenuItem
                                            onSelect={() =>
                                              update(chat, {
                                                archived: !chat.archived,
                                              })
                                            }
                                          >
                                            <Icon
                                              name={
                                                chat.archived
                                                  ? "ArchiveRestore"
                                                  : "Archive"
                                              }
                                            />
                                            {chat.archived
                                              ? "Restore"
                                              : "Archive"}{" "}
                                            chat
                                          </ContextMenuItem>
                                        </ContextMenuContent>
                                      </ContextMenu>
                                      {kids.length > 0 && (
                                        <button
                                          type="button"
                                          className="ct-kids ct-meta shrink-0"
                                          aria-label={subchatAriaLabel(
                                            kids.length,
                                            openKids,
                                            chat.title,
                                          )}
                                          aria-expanded={openKids}
                                          onClick={() =>
                                            setExpanded(
                                              openKids
                                                ? expanded.filter(
                                                    (id) => id !== chat.id,
                                                  )
                                                : [...expanded, chat.id],
                                            )
                                          }
                                        >
                                          <Icon
                                            name="Layers"
                                            className="size-3 shrink-0"
                                            aria-hidden
                                          />
                                          <span className="ct-kids-count">
                                            {kids.length}
                                          </span>
                                        </button>
                                      )}
                                    </div>
                                    {openKids &&
                                      kids.map((kid) => (
                                        <div
                                          key={kid.id}
                                          className="ctf-kid-row ml-5"
                                        >
                                          <button
                                            type="button"
                                            className="ctf-kid text-left"
                                            data-sidebar-thread-id={kid.id}
                                            aria-current={
                                              kid === active
                                                ? "page"
                                                : undefined
                                            }
                                            onClick={() => visit(kid.id)}
                                          >
                                            <SidebarMark tone={kid.tone} />
                                            <span className="ctf-kid-text">
                                              <span className="ctf-kid-title">
                                                {kid.title}
                                              </span>
                                            </span>
                                            <span className="text-caption text-subtle-foreground">
                                              {kid.time}
                                            </span>
                                          </button>
                                        </div>
                                      ))}
                                  </div>
                                );
                              })}
                            </CollapsibleContent>
                          </Collapsible>
                        ),
                    )}
                    {!feed && sections.every(({ rows }) => !rows.length) && (
                      <p className="p-3 text-center text-sm text-muted-foreground">
                        No chats found
                      </p>
                    )}
                  </div>
                </SidebarContent>
              </div>
              {compact && (
                <div className="col-start-2 row-start-1 flex items-center pr-2">
                  {account}
                </div>
              )}
            </div>
            {!compact && (
              <SceneFooter
                account={account}
                onOpen={setFooterItem}
                busy={profile.busy || profile.question}
              />
            )}
            <PopoverContent
              className="op-panel-padding w-64 text-sm"
              align="start"
              side="top"
              mobileTitle={footerItem ?? "Profile"}
              aria-label={footerItem ?? "Profile"}
              {...placement(settings)}
            >
              {footerItem === "Profile" ? (
                <>
                  <strong>Jamie Davis</strong>
                  <p className="mt-1 text-muted-foreground">
                    Personal workspace
                  </p>
                  <p className="mt-3 flex items-center gap-2">
                    <Icon name="Laptop" /> MacBook Pro
                  </p>
                  {compact && <div className="mt-3">{activitySwitch}</div>}
                </>
              ) : (
                <>
                  <strong>{footerItem}</strong>
                  <div className="mt-2 space-y-2 text-xs text-muted-foreground">
                    {footerItem === "Settings" && activitySwitch}
                    {footerItem === "Machines" && (
                      <>
                        <p>MacBook Pro · Online</p>
                        <p>Atlas build server · Offline</p>
                      </>
                    )}
                    {footerItem === "Account usage" && (
                      <UsageDetails busy={profile.busy || profile.question} />
                    )}
                    {footerItem === "Customize Omnyo" && (
                      <label className="block">
                        Feedback
                        <textarea
                          className="mt-2 block w-full rounded-md border p-2"
                          placeholder="What would you change?"
                        />
                      </label>
                    )}
                    {footerItem === "View updates" && (
                      <p>One update available for the desktop app.</p>
                    )}
                  </div>
                </>
              )}
            </PopoverContent>
          </Popover>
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
        {inbox && !compact && showing && !creating && (
          <div
            aria-label="Sidebar width"
            role="separator"
            aria-orientation="vertical"
            aria-valuenow={sidebarWidth}
            aria-valuemin={280}
            aria-valuemax={420}
            tabIndex={0}
            className="absolute inset-y-0 right-0 w-1 cursor-col-resize touch-none hover:bg-border focus-visible:bg-ring"
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                resize(sidebarWidth + (e.key === "ArrowLeft" ? -10 : 10));
              }
            }}
            onDoubleClick={() => resize(320)}
            onPointerDown={(e) => {
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                resize(e.clientX);
            }}
          />
        )}
      </Sidebar>
      {inbox && (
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
      )}
      <SidebarInset>
        <div
          data-app-content-shell=""
          inert={creating || (compact && openMobile)}
          aria-hidden={creating || (compact && openMobile) || undefined}
          data-compact-chat-chromeless={compact && !inbox ? "" : undefined}
          className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
        >
          {notice && noticeChat && !creating && (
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
                  <span className="max-w-[40%] truncate">
                    {noticeChat.title}
                  </span>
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
          {!active ? (
            <div className="m-auto flex flex-col items-center gap-4">
              <h1 className="text-xl font-semibold">
                Start your first conversation
              </h1>
              <Button onClick={launch}>Write a message</Button>
            </div>
          ) : (
            <Conversation
              positions={positions}
              example={example}
              key={active.id}
              dispatch={dispatch}
              composer={active.id === 0 ? composer : "chat"}
              compactLayout={compactLayout}
              chat={active}
              activity={activity}
              settings={settings}
              editor={editor}
              update={(patch) => update(active, patch)}
            />
          )}
          {compact && !inbox && (
            <div
              aria-hidden="true"
              data-scene-iphone-chrome=""
              className="pointer-events-none fixed inset-0 z-40"
            >
              <div className="flex h-[44px] items-center justify-between px-6 text-[11px] font-semibold tracking-tight text-foreground/85">
                <span>9:41</span>
                <span className="absolute top-[10px] left-1/2 h-[26px] w-[104px] -translate-x-1/2 rounded-full bg-background/95 ring-1 ring-border-hairline" />
                <span className="flex items-center gap-1 text-[10px] text-foreground/75">
                  <Icon name="Wifi" className="size-3.5" aria-hidden />
                </span>
              </div>
              <span className="absolute bottom-[6px] left-1/2 h-[4px] w-[124px] -translate-x-1/2 rounded-full bg-foreground/25" />
            </div>
          )}
        </div>
      </SidebarInset>
    </>
  );
}

function SceneTranscript({
  term,
  managed,
  sent,
  children,
}: {
  term: string;
  managed: boolean;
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

    if (managed) return;
    const map = list.querySelector<HTMLElement>("[data-atlas-map]");

    if (!sent && map) {
      anchor.scrollElementIntoView({ element: map, options: { block: "end" } });
    } else {
      anchor.scrollToBottom();
    }
  }, [anchor, term, sent, managed]);

  return (
    <div
      ref={transcript}
      data-timeline-row-list="top-level"
      className="flex min-w-0 flex-1 flex-col gap-4 text-prose wrap-anywhere"
    >
      {children}
    </div>
  );
}

function Conversation({
  example,
  positions,
  dispatch,
  composer,
  compactLayout,
  chat,
  activity,
  settings,
  editor,
  update,
}: {
  composer: ComposerSample;
  compactLayout: boolean;
  chat: Chat;
  example: string;
  positions: ReturnType<typeof createPositionStore>;
  dispatch: (event: FlowEvent) => void;
  activity: boolean;
  settings: Settings;
  editor: RefObject<HTMLTextAreaElement | null>;
  update: (patch: Partial<Chat>) => void;
}) {
  const compact = useIsSidebarCompactViewport();
  const [details, setDetails] = useState(false);
  const [position] = useState(() => positions(chat.id));
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const scrolled = useToolbarScrollEdge(scrollRoot, String(chat.id));
  const showing = useIsSidebarShowing();
  const [find, setFind] = useState<string | null>(null);
  const profile = scenario(composer);
  const branch = profile.labels ? branchName : "main";
  const [model, setModel] = useState(profile.labels ? modelName : "Codex");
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

    if (chat.flow) {
      dispatch({ send: message });
      setFind(null);
      editor.current?.focus();

      return;
    }

    update({
      draft: "",
      ...(glanceExample(composer) && { tone: "active", archived: false }),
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

  const headerCenter =
    find !== null ? (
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
        {!showing && <SidebarTrigger aria-label="Show sidebar" />}
        <span className="inline-flex min-w-0 max-w-[36%] items-center gap-1.5 text-xs text-muted-foreground">
          {chat.flow ? (
            <InboxMark project={chat.project} />
          ) : (
            <Icon name="Folder" className="size-4 shrink-0" />
          )}
          <span className="truncate">{chat.project}</span>
          <span aria-hidden="true">/</span>
        </span>
        <h1 className="mr-auto min-w-0 truncate text-[13.5px] font-semibold">
          {chat.title}
        </h1>
      </>
    );

  function toggleArchive() {
    if (chat.flow) dispatch("archive");
    else update({ archived: !chat.archived });
  }

  const headerActions =
    find !== null ? null : (
      <>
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
          {chat.flow && (
            <Button
              variant="ghost"
              size="icon"
              className={headerButton}
              aria-label="Chat details"
              aria-expanded={details}
              onClick={() => setDetails(!details)}
            >
              <Icon name="PanelRight" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className={headerButton}
            aria-label={
              chat.archived ? "Restore current chat" : "Archive current chat"
            }
            onClick={toggleArchive}
          >
            {chat.flow && !chat.archived ? (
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
            ) : (
              <Icon name={chat.archived ? "ArchiveRestore" : "Archive"} />
            )}
          </Button>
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
              {!chat.flow && (
                <DropdownMenuItem
                  onSelect={() => update({ pinned: !chat.pinned })}
                >
                  <Icon name={chat.pinned ? "PinOff" : "Pin"} />
                  {chat.pinned ? "Unpin" : "Pin"} chat
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={toggleArchive}>
                <Icon name={chat.archived ? "ArchiveRestore" : "Archive"} />
                {chat.archived ? "Restore" : "Archive"} chat
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </>
    );

  return (
    <div
      ref={setScrollRoot}
      data-chat-scroll-under={compact || details ? undefined : ""}
      className="flex min-h-0 flex-1 flex-col"
    >
      {!compact && (
        <div data-chat-header="" className="contents">
          <ToolbarScrollEdgeContext.Provider value={scrolled}>
            <AppPageHeader
              surface="chat"
              dense
              ownsWindowTopLeft={false}
              isWindowDragRegion={false}
              center={headerCenter}
              actions={headerActions}
            />
          </ToolbarScrollEdgeContext.Provider>
        </div>
      )}
      {compact && chat.flow && (
        <div className="flex h-10 shrink-0 items-center gap-2 px-2">
          <SidebarTrigger aria-label="Open sidebar" />
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
            {chat.title}
          </h1>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Chat details"
            aria-expanded={details}
            onClick={() => setDetails(!details)}
          >
            <Icon name="PanelRight" />
          </Button>
        </div>
      )}
      {details && (
        <div
          data-chat-details=""
          className="max-h-[28dvh] shrink-0 overflow-y-auto border-y border-border px-4 py-2 text-sm wrap-anywhere"
        >
          <div className="flex items-start gap-3">
            <strong className="flex-1">{chat.title}</strong>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Close details"
              onClick={() => setDetails(false)}
            >
              <Icon name="X" />
            </Button>
          </div>
          <p className="text-muted-foreground">
            {[
              chat.project,
              chat.setup?.machine ?? "Mac Pro",
              chat.setup?.branch ?? "main",
              chat.setup?.model ?? "6.3-Astra High",
              chat.setup?.permissions ?? "Ask for approval",
              chat.setup?.mode ?? "Chat",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      )}
      <PageShell
        {...THREAD_TIMELINE_SHELL_PROPS}
        scrollBehavior="bottom-anchor"
        viewState={chat.flow ? position : undefined}
        scrollOverlay={chat.flow ? <ConversationOutline chat={chat} /> : null}
        footerClassName={
          chat.flow
            ? "op-reply-footer"
            : THREAD_TIMELINE_SHELL_PROPS.footerClassName
        }
        topOverlay={
          compact && !chat.flow ? (
            <CompactScrollTitle
              enabled
              resetKey={chat.id}
              accessibleTitle={chat.title}
              leading={
                chat.flow ? (
                  <InboxMark project={chat.project} />
                ) : (
                  <ProjectBadge project={chat.project} />
                )
              }
              title={chat.title}
            />
          ) : null
        }
        scrollAreaClassName={cn(
          THREAD_TIMELINE_SHELL_PROPS.scrollAreaClassName,
          "op-transcript",
        )}
        maxWidthClassName="max-w-[var(--omnyo-chat-max-width,836px)]"
        footer={
          chat.flow ? (
            chat.archived ? null : (
              <Reply
                chat={chat}
                editor={editor}
                update={update}
                dispatch={dispatch}
                scenario={example}
              />
            )
          ) : (
            <SceneComposer
              sample={composer}
              compactLayout={compactLayout}
              mobile={compact}
              onArchive={(archived) => update({ archived })}
              onNotReady={() => update({ archiveDismissed: true })}
              chat={chat}
              activity={!chat.flow && activity}
              editor={editor}
              onDraft={(draft) => update({ draft })}
              onSend={send}
              onQueuedSend={(text) =>
                update({ sent: [...chat.sent, text], time: "now" })
              }
              onResolve={(answer) =>
                update({
                  tone: "active",
                  sent: answer ? [...chat.sent, answer] : chat.sent,
                })
              }
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    data-scene-model=""
                    aria-label={`Model, ${model}`}
                    size="sm"
                    variant="ghost"
                    className="h-7 min-w-0 gap-1.5 rounded-full bg-foreground/5 px-2.5 text-xs text-foreground/90 inset-ring inset-ring-foreground/5 hover:bg-foreground/10"
                  >
                    <Icon name="Bot" />
                    <span className="truncate">{model}</span>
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
                  {(profile.labels
                    ? [modelName, "Codex", "Claude", "Gemini"]
                    : ["Codex", "Claude", "Gemini"]
                  ).map((name) => (
                    <DropdownMenuItem
                      key={name}
                      onSelect={() => setModel(name)}
                    >
                      {name}
                      {name === model && (
                        <Icon name="Check" className="ml-auto" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <HoverCard
                openDelay={settings.preview}
                closeDelay={settings.close}
              >
                <HoverCardTrigger asChild>
                  <span
                    tabIndex={0}
                    data-scene-branch=""
                    aria-label={"Branch, " + branch}
                    className="flex min-w-0 items-center gap-1.5 rounded-full px-2 py-1 text-xs text-foreground/75 hover:bg-foreground/5"
                  >
                    <Icon name="GitBranch" className="size-4 shrink-0" />
                    <span className="truncate">{branch}</span>
                  </span>
                </HoverCardTrigger>
                <HoverCardContent
                  align="start"
                  side="top"
                  className="op-panel-padding text-sm"
                  {...placement(settings)}
                >
                  <strong className="wrap-anywhere">
                    {chat.project} / {branch}
                  </strong>
                  <p className="mt-1 text-muted-foreground">
                    Local checkout on MacBook Pro
                  </p>
                  <p className="mt-3 flex items-center gap-2 wrap-anywhere">
                    <Icon name="GitCommit" /> Up to date with origin/{branch}
                  </p>
                </HoverCardContent>
              </HoverCard>
            </SceneComposer>
          )
        }
      >
        <SceneTranscript
          managed={!!chat.flow}
          term={term}
          sent={chat.sent.length + (chat.flow?.messages.length ?? 0)}
        >
          {profile.history
            ? transcriptHistory.map(({ prompt, reply }, index) => (
                <div key={prompt} className="contents">
                  <div data-timeline-row-id={"u" + index}>{bubble(prompt)}</div>
                  <div
                    data-timeline-row-id={"a" + index}
                    className="whitespace-pre-line"
                  >
                    {highlight(reply)}
                  </div>
                </div>
              ))
            : chat.id === 0 && (
                <>
                  <div data-timeline-row-id="u0">
                    {bubble("How does station search work today?")}
                  </div>
                  <div data-timeline-row-id="a0" className="space-y-3">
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
                  </div>
                  <div data-timeline-row-id="u1">
                    {bubble(
                      "What is the cleanest fix so search stays fast without losing map context?",
                    )}
                  </div>
                  <div data-timeline-row-id="a1" className="space-y-3">
                    <h2 className="text-base font-semibold tracking-tight">
                      1. Layer the field directly over the map
                    </h2>
                    <p>
                      {highlight(
                        "Keep the map canvas mounted so street labels, pan offset, and zoom stay intact when search opens or closes.",
                      )}
                    </p>
                    <ul className="list-disc space-y-1.5 pl-5 text-foreground/90">
                      <li>
                        {highlight(
                          "Mount the shortcut overlay above the map with zero layout shift.",
                        )}
                      </li>
                      <li>
                        {highlight(
                          "Preload the three most recent stations for instant keyboard selection.",
                        )}
                      </li>
                      <li>
                        {highlight(
                          "Restore the previous camera bounds on Escape if the user cancels.",
                        )}
                      </li>
                    </ul>
                  </div>
                </>
              )}
          {chat.attachments?.map((file) => (
            <div
              key={file}
              className="ml-auto inline-flex items-center gap-2 text-xs text-muted-foreground"
            >
              <Icon name="Paperclip" />
              {file}
            </div>
          ))}
          {chat.prompt && (
            <div data-timeline-row-id="u-main">{bubble(chat.prompt)}</div>
          )}
          <div data-timeline-row-id="a-main" className="flex flex-col gap-4">
            {activity && chat.id === 0 && (
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button
                    className="group -ml-2 text-muted-foreground"
                    size="sm"
                    variant="ghost"
                  >
                    {chat.tone === "active" ? "Working" : "Worked for 1m 24s"}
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
                    {profile.history &&
                      transcriptHistory.map(({ prompt }, index) => (
                        <span key={prompt} className="truncate" title={prompt}>
                          Check {index + 1} · {prompt.split(".")[0]}
                        </span>
                      ))}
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
            {chat.id === 0 && !profile.history && (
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
            {chat.id === 0 && !glanceExample(composer) && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <StatusDot tone="result" />{" "}
                {profile.history
                  ? "3 routes checked"
                  : "Keyboard checks passed"}
              </div>
            )}
          </div>
          {!chat.prompt && !chat.sent.length && !chat.flow?.messages.length && (
            <h2 className="m-auto text-lead font-semibold">
              What would you like to work on?
            </h2>
          )}
          {chat.sent.map((text, index) => (
            <div key={index} data-timeline-row-id={`u-sent-${index}`}>
              {bubble(text)}
            </div>
          ))}
          {chat.flow && <Recording chat={chat} />}
          {chat.flow?.messages.map(({ from, text }, index) => (
            <div key={index} data-timeline-row-id={"run-" + index}>
              {from === "user" ? bubble(text) : highlight(text)}
            </div>
          ))}
          {chat.flow && <FlowActions chat={chat} dispatch={dispatch} />}
        </SceneTranscript>
      </PageShell>
    </div>
  );
}
