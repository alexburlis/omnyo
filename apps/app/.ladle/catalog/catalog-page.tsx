import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CopyActionButton } from "@omnyo/shared-ui/copy-button";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { PreferredThemeOverride } from "../../src/hooks/useTheme";
import {
  installForcedStates,
  type ForcedInput,
  type ForcedState,
} from "./force-state";
import { catalogEntry } from "./manifest";

const THEMES = ["light", "dark"] as const;

type Themes = "both" | (typeof THEMES)[number];

/** Where a specimen is shown. A side panel is as narrow as a phone but is used
 * with a mouse. */
type Device = "desktop" | "panel" | "tablet" | "phone";

const DEVICE_INPUT: Record<Device, ForcedInput[]> = {
  desktop: [],
  panel: [],
  tablet: ["touch"],
  phone: ["touch", "phone"],
};

const NARROW_DEVICES: ReadonlySet<Device> = new Set(["panel", "phone"]);

/** Wide stages share the row. Narrow ones keep their width and sit together. */
function themeLayoutClass(themes: Themes, isNarrow: boolean): string {
  if (isNarrow) return "flex flex-wrap items-start gap-4";

  return themes === "both"
    ? "grid grid-cols-2 gap-4 max-lg:grid-cols-1"
    : "grid gap-4";
}

type Consumer = "app" | "plugin";

interface CatalogView {
  themes: Themes;
  device: Device;
  consumer: Consumer;
}

const CatalogViewContext = createContext<CatalogView>({
  themes: "both",
  device: "desktop",
  consumer: "app",
});

/** Imports in the app and in a plugin name the same file. */
function importsFor(source: string, consumer: Consumer): string {
  if (consumer === "app") return source;

  return source
    .replaceAll("@omnyo/shared-ui/lib/", "@/lib/")
    .replaceAll("@omnyo/shared-ui/", "@/components/ui/");
}

/** A page about one entry in the manifest. */
export function CatalogPage({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const entry = catalogEntry(id);

  return (
    <CatalogFrame title={entry.title} summary={entry.need}>
      {entry.modules.length === 0 ? null : (
        <ModuleList modules={entry.modules} />
      )}
      {children}
    </CatalogFrame>
  );
}

/** The frame every catalog page shares, with the controls for its stages. */
export function CatalogFrame({
  title,
  summary,
  children,
}: {
  title: string;
  summary: string;
  children: ReactNode;
}) {
  const [themes, setThemes] = useState<Themes>(() => {
    const value = new URLSearchParams(window.location.search).get("themes");

    return value === "light" || value === "dark" ? value : "both";
  });

  const [device, setDevice] = useState<Device>(() => {
    const value = new URLSearchParams(window.location.search).get("device");

    return value === "panel" || value === "tablet" || value === "phone"
      ? value
      : "desktop";
  });

  const [consumer, setConsumer] = useState<Consumer>("app");

  useEffect(() => {
    installForcedStates();
  }, []);

  return (
    <CatalogViewContext.Provider value={{ themes, device, consumer }}>
      <main className="mx-auto flex w-full max-w-[72rem] flex-col gap-10 px-6 py-8 max-md:px-4">
        <header className="flex flex-col gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              {title}
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              {summary}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              ariaLabel="Theme"
              size="sm"
              value={themes}
              onValueChange={setThemes}
              options={[
                { value: "both", label: "Both" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
            />
            <SegmentedControl
              ariaLabel="Device"
              size="sm"
              value={device}
              onValueChange={setDevice}
              options={[
                { value: "desktop", label: "Desktop" },
                { value: "panel", label: "Side panel" },
                { value: "tablet", label: "Tablet" },
                { value: "phone", label: "Phone" },
              ]}
            />
            <SegmentedControl
              ariaLabel="Imports"
              size="sm"
              value={consumer}
              onValueChange={setConsumer}
              options={[
                { value: "app", label: "App" },
                { value: "plugin", label: "Plugin" },
              ]}
            />
          </div>
        </header>
        {children}
      </main>
    </CatalogViewContext.Provider>
  );
}

function ModuleList({ modules }: { modules: readonly string[] }) {
  const { consumer } = useContext(CatalogViewContext);

  return (
    <p className="-mt-6 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground">
      {modules.map((module) => (
        <span key={module}>
          {importsFor(`@omnyo/shared-ui/${module}`, consumer)}
        </span>
      ))}
    </p>
  );
}

export function Guide({
  use,
  avoid,
}: {
  use: readonly string[];
  avoid: readonly string[];
}) {
  return (
    <div className="grid grid-cols-2 gap-6 text-sm max-md:grid-cols-1">
      <GuideList title="Use it for" items={use} />
      <GuideList title="Use something else for" items={avoid} />
    </div>
  );
}

function GuideList({
  title,
  items,
}: {
  title: string;
  items: readonly string[];
}) {
  return (
    <section>
      <h2 className="font-semibold text-foreground">{title}</h2>
      <ul className="mt-1.5 flex flex-col gap-1 text-muted-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

export function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        {note === undefined ? null : (
          <p className="mt-0.5 max-w-2xl text-sm text-muted-foreground">
            {note}
          </p>
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * Draws its children once per chosen theme, on the chosen device. Overlays
 * portal out of the stage, so show those with `Frames`.
 */
export function Stage({
  surface = "background",
  className,
  children,
}: {
  surface?: "background" | "sidebar";
  className?: string;
  children: ReactNode;
}) {
  const { themes, device } = useContext(CatalogViewContext);
  const isNarrow = NARROW_DEVICES.has(device);

  return (
    <div className={themeLayoutClass(themes, isNarrow)}>
      {THEMES.filter((theme) => themes === "both" || themes === theme).map(
        (theme) => (
          <PreferredThemeOverride key={theme} value={theme}>
            <PhoneViewport enabled={device === "phone"}>
              <div
                data-force={DEVICE_INPUT[device].join(" ")}
                className={cn(
                  theme,
                  "min-w-0 overflow-x-auto rounded-2xl border border-border text-foreground",
                  surface === "sidebar" ? "bg-sidebar" : "bg-background",
                  isNarrow && "w-[360px] max-w-full",
                )}
              >
                <div className={cn("p-5 max-md:p-4", className)}>
                  {children}
                </div>
              </div>
            </PhoneViewport>
          </PreferredThemeOverride>
        ),
      )}
    </div>
  );
}

function PhoneViewport({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  if (!enabled) return children;

  return (
    <CompactViewportOverrideProvider isCompactViewport>
      {children}
    </CompactViewportOverrideProvider>
  );
}

/** A labelled cell. Lay several out in a `SpecimenGrid`. */
export function Specimen({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function SpecimenGrid({
  minWidth = "7rem",
  children,
}: {
  /** The narrowest a cell may get before the grid wraps. */
  minWidth?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="grid items-start gap-x-4 gap-y-5"
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${minWidth}), 1fr))`,
      }}
    >
      {children}
    </div>
  );
}

/**
 * Holds its one child in a state, drawn by the child's own rules. When the
 * control sits deeper, as in a field with an icon, name it with `target`.
 */
export function Force({
  state,
  target,
  children,
}: {
  state: ForcedState | readonly ForcedState[];
  /** A selector for the control inside the child. */
  target?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const forced = typeof state === "string" ? state : state.join(" ");

  useEffect(() => {
    if (target === undefined) return;
    const control = ref.current?.querySelector<HTMLElement>(target);

    if (control) control.dataset.forceSelf = forced;
  }, [forced, target]);

  return (
    <span
      ref={ref}
      className="contents"
      data-force={target === undefined ? forced : undefined}
    >
      {children}
    </span>
  );
}

/**
 * The example a reader copies. `source` is the `?raw` import of the file that
 * exports `children`, so the code shown is the code that ran.
 */
export function Example({
  title = "Example",
  note,
  source,
  surface,
  children,
}: {
  title?: string;
  note?: ReactNode;
  source: string;
  surface?: "background" | "sidebar";
  children: ReactNode;
}) {
  const { consumer } = useContext(CatalogViewContext);
  const code = importsFor(source, consumer).trim();

  return (
    <Section title={title} note={note}>
      <Stage surface={surface}>{children}</Stage>
      <div className="relative min-w-0 rounded-2xl border border-border bg-surface-recessed">
        <CopyActionButton
          text={code}
          label="Copy example"
          variant="outline"
          onCopyText={copyText}
          className="absolute top-2 right-2"
        />
        <pre className="max-h-96 overflow-auto p-4 font-mono text-xs leading-relaxed text-foreground">
          {code}
        </pre>
      </div>
    </Section>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    return false;
  }
}

/** Keys and what they do, or any other pair of columns. */
export function Facts({
  columns,
  rows,
}: {
  columns: readonly [string, string, ...string[]];
  rows: readonly (readonly ReactNode[])[];
}) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-border">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-border text-xs text-muted-foreground">
          <tr>
            {columns.map((column) => (
              <th key={column} className="px-4 py-2 font-medium">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((cells, row) => (
            <tr key={row}>
              {cells.map((cell, index) => (
                <td
                  key={index}
                  className={cn(
                    "px-4 py-2 align-top",
                    index > 0 && "text-muted-foreground",
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Another story in its own window, once per chosen theme. Use it for anything
 * that portals or reads the real viewport, such as a menu or a sheet. Wide
 * frames stack, because half a page is narrow enough to count as a phone.
 */
export function Frames({ story, height }: { story: string; height: number }) {
  const { themes, device } = useContext(CatalogViewContext);
  const isNarrow = NARROW_DEVICES.has(device);

  return (
    <div
      className={
        isNarrow ? themeLayoutClass(themes, true) : "grid gap-4 overflow-x-auto"
      }
    >
      {THEMES.filter((theme) => themes === "both" || themes === theme).map(
        (theme) => (
          <iframe
            key={theme}
            loading="lazy"
            title={`${story} in the ${theme} theme`}
            src={`?story=${story}&theme=${theme}&mode=preview&frame=${device}`}
            style={{ height }}
            className={cn(
              "rounded-2xl border border-border bg-background",
              isNarrow ? "w-[360px] max-w-full" : "w-full min-w-[800px]",
            )}
          />
        ),
      )}
    </div>
  );
}

/** The body of a story that is only ever shown inside `Frames`. */
export function FrameBody({ children }: { children: ReactNode }) {
  const isTouch = /[?&]frame=(tablet|phone)\b/.test(window.location.search);
  const isPhone = /[?&]frame=phone\b/.test(window.location.search);

  useEffect(() => {
    installForcedStates();
    document.body.dataset.force = [
      isTouch ? "touch" : "",
      isPhone ? "phone" : "",
    ].join(" ");
  }, [isPhone, isTouch]);

  return <div className="flex justify-center p-6">{children}</div>;
}
