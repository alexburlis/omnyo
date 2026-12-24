import {
  useEffect,
  useEffectEvent,
  useRef,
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
import { NavStrip, NavStripItem } from "@omnyo/shared-ui/nav-strip";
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
import "@/components/layout/AppPageHeader.css";
import type { Settings } from "./settings";
import "./scene.css";

type SceneProps = { settings: Settings; replay: number };

const all = "All projects";

const projects = ["Atlas", "Notebook", "Studio"];

const sections = { Chats: "MessageSquare", Pinned: "Pin", Archive: "Archive" };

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
    <SidebarProvider framed className="h-dvh">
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
  const [selected, select] = useState(0);
  const [scope, setScope] = useState(all);
  const [section, setSection] = useState("Chats");
  const [query, search] = useState("");
  const [activity, setActivity] = useState(true);
  const active = threads.find((chat) => chat.id === selected);
  const editor = useRef<HTMLTextAreaElement>(null);

  const revealMenu = useEffectEvent(() => {
    if (compact) openMobileSidebar();
    else setOpen(true);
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
    select(id);

    if (compact) closeMobileSidebar();
  }

  function filter(project: string) {
    setScope(project);
    setSection("Chats");
    search("");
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
    filter(scope);
    visit(id);
    requestAnimationFrame(() => editor.current?.focus());
  }

  const visible = threads.filter(
    (chat) =>
      (scope === all || scope === chat.project) &&
      (section === "Archive"
        ? chat.archived
        : !chat.archived && (section === "Chats" || chat.pinned)) &&
      chat.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const navigation = (
    <NavStrip label="Chat lists" variant={compact ? "captioned" : "inline"}>
      {Object.entries(sections).map(([label, icon]) => (
        <NavStripItem
          key={label}
          label={label}
          icon={<Icon name={icon} />}
          selected={section === label}
          onClick={() => setSection(label)}
        />
      ))}
    </NavStrip>
  );

  return (
    <>
      <Sidebar>
        <div className="flex h-full flex-col gap-2 px-2">
          {!compact && (
            <>
              <div className="flex h-14 shrink-0 items-center justify-between pt-2 pl-2 text-sm font-semibold">
                Chats
                <SidebarTrigger />
              </div>
              {navigation}
            </>
          )}
          <div className="flex shrink-0 items-center gap-1">
            <DropdownMenu open={showing && menu} onOpenChange={setMenu}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  data-scene-projects=""
                  className="mr-auto min-w-0 gap-1 px-2 font-[650] max-md:text-[21px]"
                >
                  <span className="truncate">{scope}</span>
                  <Icon
                    name="ChevronDown"
                    className="size-3.5 text-muted-foreground"
                  />
                </Button>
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
                    <Icon name="Folder" />
                    <span className="flex-1">{project}</span>
                    {scope === project && <Icon name="Check" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {compact ? (
              <SidebarTrigger />
            ) : (
              <Button
                size="icon-sm"
                aria-label="New chat"
                onClick={() => newChat()}
              >
                <Icon name="MessageSquarePlus" />
              </Button>
            )}
          </div>
          <SearchField
            surface="recessed"
            aria-label="Search chats"
            placeholder="Search chats"
            value={query}
            onValueChange={search}
            clearOnEscape
          />
          <SidebarContent>
            {projects.map((project) => {
              const rows = visible.filter((chat) => chat.project === project);

              return (
                rows.length > 0 && (
                  <section key={project}>
                    <h2 className="flex items-center gap-2 px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      <Icon name="Folder" className="size-4" />
                      {project}
                    </h2>
                    {rows.map((chat) => (
                      <ContextMenu key={chat.id}>
                        <ContextMenuTrigger asChild>
                          <button
                            type="button"
                            data-sidebar-thread-id={chat.id}
                            aria-label={chat.title}
                            aria-current={chat === active ? "page" : undefined}
                            className={cn(
                              SIDEBAR_ROW_BASE_CLASS,
                              chat === active
                                ? SIDEBAR_ROW_SELECTED_STATE_CLASS
                                : SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
                              "min-h-8 px-2 text-left max-md:min-h-10",
                            )}
                            onClick={() => visit(chat.id)}
                          >
                            {activity && (
                              <StatusDot tone={chat.tone} className="mx-0.5" />
                            )}
                            <span className="flex-1 truncate">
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
                          <ContextMenuItem onSelect={() => visit(chat.id)}>
                            <Icon name="MessageSquare" />
                            Open chat
                          </ContextMenuItem>
                          <ContextMenuItem
                            onSelect={() =>
                              update(chat, { pinned: !chat.pinned })
                            }
                          >
                            <Icon name={chat.pinned ? "PinOff" : "Pin"} />
                            {chat.pinned ? "Unpin" : "Pin"} chat
                          </ContextMenuItem>
                          <ContextMenuItem
                            onSelect={() => filter(chat.project)}
                          >
                            <Icon name="Folder" />
                            Show all chats in {chat.project}
                          </ContextMenuItem>
                          <ContextMenuItem onSelect={() => newChat(chat)}>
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
                                chat.archived ? "ArchiveRestore" : "Archive"
                              }
                            />
                            {chat.archived ? "Restore" : "Archive"} chat
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    ))}
                  </section>
                )
              );
            })}
            {!visible.length && (
              <p className="p-3 text-center text-sm text-muted-foreground">
                No chats found
              </p>
            )}
          </SidebarContent>
          <div className="flex items-center gap-2 rounded-xl bg-surface-recessed p-1">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon-sm"
                  aria-label="Profile"
                  className="rounded-full text-caption"
                >
                  JD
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
                <p className="mt-1 text-muted-foreground">Personal workspace</p>
                <p className="mt-3 flex items-center gap-2">
                  <Icon name="Laptop" /> MacBook Pro
                </p>
              </PopoverContent>
            </Popover>
            <label className="ml-auto flex items-center gap-2 pr-2 text-xs text-muted-foreground">
              Show activity
              <Switch
                aria-label="Show activity"
                checked={activity}
                onCheckedChange={setActivity}
              />
            </label>
          </div>
          {compact && (
            <>
              <Button onClick={() => newChat()}>
                <Icon name="MessageSquarePlus" />
                New chat
              </Button>
              {navigation}
            </>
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
  const viewport = useRef<HTMLDivElement>(null);
  const term = find?.trim() ?? "";

  useEffect(() => {
    const list = viewport.current;

    if (!list) return;

    if (term) list.querySelector("mark")?.scrollIntoView({ block: "center" });
    else list.scrollTop = list.scrollHeight;
  }, [term, chat.sent.length]);

  function highlight(text: string) {
    if (!term) return text;
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    return text
      .split(new RegExp("(" + literal + ")", "gi"))
      .map((s, index) => (index % 2 ? <mark key={index}>{s}</mark> : s));
  }

  function bubble(text: string) {
    return (
      <p className="ml-auto w-fit max-w-[70%] rounded-2xl border border-border-seam bg-surface-recessed px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap dark:bg-secondary dark:text-secondary-foreground">
        {highlight(text)}
      </p>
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

  const title = (
    <header
      className={cn(
        "flex h-(--omnyo-app-chrome-row-height) shrink-0 items-center gap-1 px-3",
        !compact && "chat-page-header",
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
          <Icon
            name="Folder"
            className="size-4 shrink-0 text-muted-foreground"
          />
          {!compact && (
            <span className="flex items-center gap-1 text-sm text-muted-foreground">
              {chat.project}
              <Icon name="ChevronRight" className="size-3" />
            </span>
          )}
          <h1 className="mr-auto min-w-0 truncate px-1 text-sm font-semibold">
            {chat.title}
          </h1>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Find in chat"
            onClick={() => setFind("")}
          >
            <Icon name="Search" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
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
        </>
      )}
    </header>
  );

  return (
    <>
      {!compact && title}
      <div
        ref={viewport}
        className="op-transcript min-h-0 flex-1 overflow-y-auto"
      >
        <div className="op-reading flex min-h-full flex-col gap-5 py-5 text-prose wrap-anywhere">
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
        </div>
      </div>
      <div className="op-reading pt-1 md:pb-4">
        <div
          data-follow-up-composer-anchor=""
          data-composer-prompt-visible=""
          className="p-2"
        >
          <textarea
            ref={editor}
            aria-label="Message"
            value={chat.draft}
            placeholder={
              chat.prompt || chat.sent.length
                ? "Ask a follow-up"
                : "Ask anything"
            }
            rows={2}
            className="block w-full resize-none bg-transparent px-2 py-1 text-base outline-none placeholder:text-muted-foreground"
            onChange={(e) => update({ draft: e.target.value })}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="mt-1 flex min-w-0 items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  data-scene-model=""
                  size="sm"
                  variant="ghost"
                  className="min-w-0 gap-1"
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
                  className="flex min-w-0 items-center gap-1 rounded-md p-1 text-xs text-muted-foreground hover:bg-state-hover"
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
            <Button
              className="ml-auto shrink-0 rounded-full"
              aria-label="Send message"
              size="icon-sm"
              disabled={!chat.draft.trim()}
              onClick={send}
            >
              <Icon name="ArrowUp" />
            </Button>
          </div>
        </div>
      </div>
      {compact && title}
    </>
  );
}
