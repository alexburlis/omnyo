import {
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  experimental_usePageBreadcrumbs,
  experimental_usePluginId,
  type ExperimentalPageBreadcrumb,
  useRealtimeConnectionState,
} from "@omnyo/plugin-sdk/app";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import type { Lifecycle, Phase } from "./data/contract.js";
import { useMachines } from "./data/hooks.js";
import { useQueryStore } from "./data/query.js";
import { Chip, formatClock, type RunTone } from "./primitives.js";
import { formatRoute, PANEL_PATH, type Route } from "./routes.js";

export type Go = (route: Route, options?: { replace?: boolean }) => void;

export function useGo(): Go {
  const navigate = experimental_useAppNavigate();

  return useCallback<Go>(
    (route, options) => {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: formatRoute(route),
        replace: options?.replace === true,
      });
    },
    [navigate],
  );
}

type Announce = (message: string) => void;

const AnnounceContext = createContext<Announce>(() => undefined);

export function useAnnounce(): Announce {
  return useContext(AnnounceContext);
}

export function Announcer({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  const lastAt = useRef(0);
  const queued = useRef<string | null>(null);
  const timer = useRef<number | null>(null);

  const announce = useCallback<Announce>((next) => {
    const now = Date.now();
    const wait = Math.max(0, 2000 - (now - lastAt.current));

    queued.current = next;

    if (timer.current !== null) return;

    timer.current = window.setTimeout(() => {
      timer.current = null;
      lastAt.current = Date.now();
      setMessage(queued.current ?? "");
      queued.current = null;
    }, wait);
  }, []);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div className="sr-only" aria-live="polite" role="status">
        {message}
      </div>
    </AnnounceContext.Provider>
  );
}

export type MachineTab = "activity" | "graph" | "draft" | "versions" | "settings";

export function shortId(id: string): string {
  const body = id.includes("_") ? id.slice(id.indexOf("_") + 1) : id;

  return body.slice(0, 8);
}

export function MachineTabs({ machineId, active }: { machineId: string; active: MachineTab }) {
  const go = useGo();

  const tabs: { key: MachineTab; label: string; route: Route }[] = [
    { key: "activity", label: "Activity", route: { screen: "machine", machineId } },
    { key: "graph", label: "Graph", route: { screen: "graph", machineId } },
    { key: "draft", label: "Edit draft", route: { screen: "draft", machineId, selection: null } },
    { key: "versions", label: "Versions", route: { screen: "versions", machineId } },
    { key: "settings", label: "Settings", route: { screen: "settings", machineId } },
  ];

  return (
    <nav className="stm-tabs-nav" aria-label="Machine sections">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          className="stm-tab"
          aria-current={tab.key === active ? "page" : undefined}
          onClick={() => tab.key !== active && go(tab.route)}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  );
}

/** Maps a run's lifecycle and phase onto the live status colour language. */
export function runTone(lifecycle: Lifecycle, phase: Phase | null): RunTone {
  if (phase === "needs-person" || phase === "uncertain") return "attention";

  switch (lifecycle) {
    case "running":
    case "stopping":
      return "live";
    case "paused":
      return "paused";
    case "failed":
      return "failed";
    case "stopped":
    case "completed":
      return "ended";
  }
}

/** The "Published vN" / "Not published" chip every machine-section header shows. */
export function PublishedChip({ versionNumber }: { versionNumber: number | null }) {
  return versionNumber === null ? (
    <Chip>Not published</Chip>
  ) : (
    <Chip tone="success">Published v{versionNumber}</Chip>
  );
}

/** Graph · Outline · Activity: how the page body shows the machine. */
export function ViewSwitch<View extends string>({
  value,
  options,
  onChange,
}: {
  value: View;
  options: readonly { value: NoInfer<View>; label: string; ariaLabel?: string }[];
  onChange(next: NoInfer<View>): void;
}) {
  return (
    <SegmentedControl
      className="stm-view-switch"
      size="sm"
      ariaLabel="View"
      value={value}
      onValueChange={onChange}
      options={options}
    />
  );
}

/** The icon toggle that opens the docked details panel. */
export function DetailsToggle({
  label,
  pressed,
  onToggle,
}: {
  label: string;
  pressed: boolean;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      className="stm-icon-toggle"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onToggle}
    >
      <Icon name="PanelRight" fallback="Info" aria-hidden />
    </button>
  );
}

export { FloatingPanel } from "./panel.js";

/** One step of a page's path: its project, or a labelled page of this plugin. */
export type Crumb = { projectId: string } | { label: string; route?: Route };

/**
 * The project › machine › … path of a machine's page, matching the project
 * sidebar; the machine links to its Activity when `tail` names a deeper page.
 * Null until the machine loads.
 */
export function useMachineCrumbs(
  machineId: string,
  tail: readonly Crumb[] = [],
): readonly Crumb[] | null {
  const machine = useMachines(null).data?.find((item) => item.machineId === machineId);

  if (machine === undefined) return null;

  return [
    { projectId: machine.projectId },
    tail.length === 0
      ? { label: machine.name }
      : { label: machine.name, route: { screen: "machine", machineId } },
    ...tail,
  ];
}

function usePageCrumbs(crumbs: readonly Crumb[] | null): void {
  const panelHref = `/plugins/${encodeURIComponent(experimental_usePluginId())}/${PANEL_PATH}`;

  experimental_usePageBreadcrumbs(
    crumbs?.map((crumb): ExperimentalPageBreadcrumb => {
      if ("projectId" in crumb) return crumb;

      if (crumb.route === undefined) return { label: crumb.label };

      const subPath = formatRoute(crumb.route);

      return { label: crumb.label, href: subPath === "" ? panelHref : `${panelHref}/${subPath}` };
    }) ?? null,
  );
}

/**
 * One slim header row: status and a quiet meta line, then section tabs, then
 * view controls and actions. Omnyo's header above it names the page with
 * `crumbs` (project › machine › run), so the title is only announced. Flush
 * pages fill the body with a canvas; the others scroll a centred column.
 */
export function Page({
  crumbs = null,
  keepTitle = false,
  title,
  titleExtra,
  meta,
  tabs,
  views,
  actions,
  banner,
  children,
  flush = false,
  width = "default",
}: {
  crumbs?: readonly Crumb[] | null;
  /** Keep an interactive title (such as rename) visible beside the crumbs. */
  keepTitle?: boolean;
  title: ReactNode;
  titleExtra?: ReactNode;
  meta?: ReactNode;
  tabs?: ReactNode;
  views?: ReactNode;
  actions?: ReactNode;
  banner?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  width?: "default" | "narrow";
}) {
  usePageCrumbs(crumbs);

  return (
    <section
      className={`stm-page${flush ? " stm-page--flush" : ""}`}
      aria-labelledby="stm-page-title"
    >
      <header className="stm-page-bar">
        <div className="stm-page-bar-lead">
          <div className="stm-page-heading">
            <div className="stm-page-title-row">
              <h1
                id="stm-page-title"
                className={
                  crumbs === null || keepTitle ? "stm-page-title" : "stm-page-title sr-only"
                }
              >
                {title}
              </h1>
              {titleExtra}
            </div>
            {meta === undefined ? null : <div className="stm-page-meta">{meta}</div>}
          </div>
        </div>
        {tabs === undefined ? null : <div className="stm-page-bar-tabs">{tabs}</div>}
        {views === undefined && actions === undefined ? null : (
          <div className="stm-page-bar-end">
            {views}
            {actions === undefined ? null : <div className="stm-page-bar-actions">{actions}</div>}
          </div>
        )}
      </header>
      <div className="stm-page-banners">
        <ReconnectBanner />
        {banner}
      </div>
      <div className="stm-page-body">
        {flush ? (
          children
        ) : (
          <div className={`stm-page-column${width === "narrow" ? " stm-page-column--narrow" : ""}`}>
            {children}
          </div>
        )}
      </div>
    </section>
  );
}

export function ReconnectBanner() {
  const connection = useRealtimeConnectionState();
  const store = useQueryStore();
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);

  useEffect(() => store.onAnyChange(() => setLastUpdate(Date.now())), [store]);

  if (connection !== "reconnecting") return null;

  return (
    <div className="stm-reconnect" role="status">
      Reconnecting… Live status may be out of date.
      {lastUpdate === null ? "" : ` Last update ${formatClock(lastUpdate)}.`}
    </div>
  );
}

export function useConnectionFrozen(): boolean {
  return useRealtimeConnectionState() === "reconnecting";
}
