import { useRef, useState, type CSSProperties } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { NavAction, NavStrip, NavStripItem } from "@omnyo/shared-ui/nav-strip";
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { defaultPinnedToolKeys } from "@/components/plugin/pluginNavSidebarOrder";
import { GlassDockItem } from "@/components/sidebar/glassy/glass-dock";
import { GlassInput } from "@/components/sidebar/glassy/glass-input";
import {
  SidebarTrigger,
  useIsSidebarCompactViewport,
} from "@/components/ui/sidebar";
import "@/components/sidebar/app-rail.css";
import "@/components/sidebar/glassy/app-picker.css";
import "@/components/sidebar/lit.css";
import "../../../../standalone-plugins/chat-topics/app.css";

const spaces = [
  { id: "inbox", label: "Inbox" },
  { id: "agents", label: "Chats" },
  { id: "bots", label: "Bots" },
  { id: "team", label: "Team" },
  { id: "work", label: "Tasks" },
  { id: "canvas", label: "Canvas" },
] as const;

const tools = [
  { id: "workspace-github/github", label: "GitHub", icon: "Github" },
] as const;

const pinned = defaultPinnedToolKeys(null);

const desktop = [...spaces, ...tools.filter(({ id }) => pinned.includes(id))];

type App = (typeof desktop)[number];

type Route = { app: App["label"]; selected: number; scope: string };

export function useSceneNavigation(
  scope: string,
  inbox?: {
    first: number;
    start?: "Chats" | "Inbox";
    markRead: (id: number) => void;
  },
) {
  const [history, setHistory] = useState<{ routes: Route[]; index: number }>({
    routes: [
      {
        app: inbox ? (inbox.start ?? "Inbox") : "Chats",
        selected: inbox?.first ?? 0,
        scope,
      },
    ],
    index: 0,
  });

  const [browsing, browse] = useState(false);
  const current = history.routes[history.index]!;

  function navigate(change: Partial<Route>) {
    browse(false);
    const next = { ...current, ...change };

    if (change.selected !== undefined) inbox?.markRead(next.selected);

    if (
      next.app === current.app &&
      next.selected === current.selected &&
      next.scope === current.scope
    )
      return;
    const routes = [...history.routes.slice(0, history.index + 1), next];
    setHistory({ routes, index: routes.length - 1 });
  }

  function step(direction: -1 | 1) {
    const index = history.index + direction;

    const route = history.routes[index];

    if (!route) return;

    if (route.selected !== current.selected) inbox?.markRead(route.selected);
    browse(false);
    setHistory({ ...history, index });
  }

  return {
    ...current,
    browsing,
    browse,
    navigate,
    back: history.index > 0 ? () => step(-1) : undefined,
    forward:
      history.index + 1 < history.routes.length ? () => step(1) : undefined,
  };
}

type Navigation = ReturnType<typeof useSceneNavigation>;

function glyph(item: App) {
  return (
    <Icon
      name={"icon" in item ? item.icon : NAVIGATION_ICONS[item.id]}
      aria-hidden
    />
  );
}

export function AppRail({ navigation }: { navigation: Navigation }) {
  const compact = useIsSidebarCompactViewport();
  const { app, navigate, browsing, browse, back, forward } = navigation;
  const items = compact ? spaces : desktop;

  return (
    <>
      {!compact && (
        <div className="flex h-10 shrink-0 items-center gap-0.5 pr-1.5">
          <div className="flex min-w-0 flex-1 justify-center text-sm font-semibold">
            <button
              type="button"
              className="picker-title flex h-8 min-w-0 items-center gap-1.5 rounded-full px-3"
              aria-expanded={browsing}
              aria-label={app + " · All apps"}
              onClick={() => browse(!browsing)}
              onKeyDown={(event) => {
                if (event.key === "Escape") browse(false);
              }}
            >
              <span className="truncate">{app}</span>
              <Icon
                name="ChevronDown"
                className="size-3 shrink-0 text-muted-foreground"
                aria-hidden
              />
            </button>
          </div>
          {(["Back", "Forward"] as const).map((label) => {
            const action = label === "Back" ? back : forward;

            return (
              <Button
                key={label}
                variant="ghost"
                size="icon"
                aria-label={label}
                disabled={!action}
                onClick={action}
                className={cn(
                  "size-7 shrink-0 rounded-[8px] p-0",
                  CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
                )}
              >
                <Icon
                  name={label === "Back" ? "ChevronLeft" : "ChevronRight"}
                  aria-hidden
                />
              </Button>
            );
          })}
          <SidebarTrigger
            aria-label="Hide sidebar"
            className={cn(
              "size-7 rounded-[8px]",
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
            )}
          />
        </div>
      )}
      <nav
        aria-label="Primary navigation"
        className={
          compact ? "w-full px-1.5 pt-0.5 pb-1" : "shrink-0 px-2.5 pb-2"
        }
        style={
          {
            "--rail-glyph": "20px",
            "--rail-count": items.length,
          } as CSSProperties
        }
      >
        <NavStrip
          label="Apps"
          className={compact ? undefined : "omnyo-app-rail"}
          variant={compact ? "captioned" : "inline"}
          trailing={
            compact ? (
              <NavAction
                icon={<Icon name={NAVIGATION_ICONS.tools} aria-hidden />}
                label="Tools"
                active={browsing || tools.some((tool) => tool.label === app)}
                onClick={() => browse(!browsing)}
              />
            ) : undefined
          }
        >
          {items.map((item) => (
            <span key={item.id} role="none">
              <NavStripItem
                icon={glyph(item)}
                label={compact ? item.label : ""}
                tooltip={item.label}
                aria-label={item.label}
                selected={app === item.label}
                aria-current={app === item.label ? "page" : undefined}
                onClick={() => navigate({ app: item.label })}
              />
            </span>
          ))}
        </NavStrip>
      </nav>
    </>
  );
}

export function AppPicker({ navigation }: { navigation: Navigation }) {
  const compact = useIsSidebarCompactViewport();
  const [query, search] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const prompt = compact ? "Find a tool" : "Search apps";

  const results = (compact ? tools : desktop).filter((item) =>
    item.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <section
      className="app-picker picker-inline flex min-h-0 flex-1 flex-col"
      aria-label={compact ? "Tools" : "All apps"}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;

        if (event.key === "Escape") {
          event.stopPropagation();
          navigation.browse(false);
        } else if (
          event.key === "Enter" &&
          event.target === input.current &&
          results[0]
        ) {
          navigation.navigate({ app: results[0].label });
        }
      }}
    >
      <div className="picker-header">
        <div className="picker-search">
          <Icon
            name="Search"
            aria-hidden
            className="pointer-events-none absolute left-3 size-4 text-muted-foreground"
          />
          <GlassInput
            ref={input}
            autoFocus
            aria-label={prompt}
            placeholder={prompt}
            value={query}
            onChange={(event) => search(event.target.value)}
          />
          {query && (
            <Button
              className="absolute right-2 rounded-full"
              variant="ghost"
              size="icon-xs"
              aria-label="Clear search"
              onClick={() => {
                search("");
                input.current?.focus();
              }}
            >
              <Icon name="X" aria-hidden />
            </Button>
          )}
        </div>
      </div>
      <div className="picker-results">
        {results.map((item) => (
          <div key={item.id} className="picker-cell" data-app={item.id}>
            <GlassDockItem
              label={item.label}
              onClick={() => navigation.navigate({ app: item.label })}
            >
              <span className="picker-art">{glyph(item)}</span>
            </GlassDockItem>
          </div>
        ))}
        {!results.length && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {compact ? "No tools found" : "No apps found"}
          </p>
        )}
      </div>
      <div className="picker-actions">
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Icon name="Layers" className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{navigation.scope}</span>
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="picker-link"
          onClick={() => navigation.browse(false)}
        >
          Close
        </Button>
      </div>
    </section>
  );
}

export function ProjectBadge({ project }: { project: string }) {
  return (
    <span
      className={cn(
        "grid size-[18px] shrink-0 place-items-center rounded-[5px] text-[10px] leading-none font-bold text-sidebar-foreground",
        project === "Atlas"
          ? "bg-timeline-accent/25"
          : project === "Notebook"
            ? "bg-success/25"
            : "bg-attention/25",
      )}
      aria-hidden
      title={project}
    >
      {project[0]}
    </span>
  );
}
