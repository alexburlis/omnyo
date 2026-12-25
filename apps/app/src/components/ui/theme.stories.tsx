import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Card } from "@omnyo/shared-ui/card";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import {
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_DOT_SIZE_CLASS,
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@omnyo/shared-ui/coarse-pointer-sizing";
import { FileDropZone } from "@omnyo/shared-ui/file-drop-zone";
import {
  FIELD_FOCUS_RING_CLASS,
  FIELD_INVALID_CLASS,
  FOCUS_RING_CLASS,
  INSET_FOCUS_RING_CLASS,
} from "@omnyo/shared-ui/focus-ring";
import { GlassToast } from "@omnyo/shared-ui/glass-toast";
import {
  MachinePlatformIcon,
  PLATFORM_LABELS,
} from "@omnyo/shared-ui/machine-platform-icon";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  MENU_COMPACT_ITEM_BASE_CLASS,
  MENU_CONTENT_BASE_CLASS,
  MENU_ITEM_BASE_CLASS,
} from "@omnyo/shared-ui/menu-styles";
import {
  CONTROL_HOVER_TRANSITION,
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
  HOVER_DELAY_MS,
  MOTION_DURATION_MS,
  MOTION_EASE,
  getDisclosureRevealClass,
  usePrefersReducedMotion,
  type MotionEaseName,
} from "@omnyo/shared-ui/motion";
import { Notice } from "@omnyo/shared-ui/notice";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";
import {
  PROJECT_LIST_ACTION_BUTTON_CLASS,
  SIDEBAR_ROW_SELECTED_STATE_CLASS,
} from "@omnyo/shared-ui/sidebar-row-classes";
import {
  StatusBadge,
  StatusDot,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import { Switch } from "@omnyo/shared-ui/switch";
import {
  CatalogPage,
  Example,
  Facts,
  Force,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { InvalidFieldExample } from "../../../.ladle/catalog/examples/states";
import statesSource from "../../../.ladle/catalog/examples/states.tsx?raw";
import { APP_OVERLAY_LAYER } from "./app-overlay-layers";

export default { title: "foundations" };

type Rgba = readonly [number, number, number, number];

const UNPARSED_COLOR = "#010203";

let pixel: CanvasRenderingContext2D | null = null;

function pixelContext(): CanvasRenderingContext2D {
  if (pixel !== null) return pixel;

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (context === null) {
    throw new Error("The catalog needs a 2D canvas to measure colors.");
  }

  pixel = context;

  return context;
}

/**
 * Paints the colors over each other, bottom first, and reads back the sRGB
 * pixel. Computed colors come back as oklch, oklab or color-mix results, and
 * the canvas is the one place that converts all of them. Null when the
 * browser cannot parse one of the colors.
 */
function composite(colors: readonly string[]): Rgba | null {
  const context = pixelContext();
  context.clearRect(0, 0, 1, 1);

  for (const color of colors) {
    context.fillStyle = UNPARSED_COLOR;
    context.fillStyle = color;

    if (context.fillStyle === UNPARSED_COLOR) return null;
    context.fillRect(0, 0, 1, 1);
  }

  const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(
    0,
    0,
    1,
    1,
  ).data;

  return [red, green, blue, alpha / 255];
}

/** The background colors behind an element, down to the first opaque one. */
function backdropOf(element: Element | null): string[] | null {
  const layers: string[] = [];

  for (let node = element; node !== null; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    const alpha = composite([color])?.[3] ?? 0;

    if (alpha === 0) continue;
    layers.unshift(color);

    if (alpha >= 1) return layers;
  }

  return null;
}

function channel(value: number): number {
  const share = value / 255;

  return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
}

function luminance([red, green, blue]: Rgba): number {
  return (
    0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  );
}

function contrastOver(color: string, behind: Element | null): number | null {
  const backdrop = backdropOf(behind);

  if (backdrop === null) return null;
  const back = composite(backdrop);
  const front = composite([...backdrop, color]);

  if (back === null || front === null) return null;

  const [lighter, darker] = [luminance(front), luminance(back)].sort(
    (first, second) => second - first,
  );

  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
}

function subjectOf(target: HTMLElement): Element {
  return target.firstElementChild ?? target;
}

/**
 * Reads a value from the rendered page once it has painted, and again when
 * the element changes size, such as when the device above switches to Phone.
 * `read` must be a stable function.
 */
function useReading<T>(
  read: (target: HTMLElement) => T,
): [(element: HTMLElement | null) => void, T | null] {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [value, setValue] = useState<T | null>(null);

  useEffect(() => {
    if (target === null) return;

    const element = target;
    let frame = 0;

    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setValue(read(element)));
    };

    const observer = new ResizeObserver(update);
    observer.observe(element);
    observer.observe(subjectOf(element));
    update();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [target, read]);

  return [setTarget, value];
}

function px(value: number): string {
  return `${Math.round(value * 10) / 10} px`;
}

function readTextContrast(target: HTMLElement): number | null {
  const subject = subjectOf(target);

  return contrastOver(getComputedStyle(subject).color, subject);
}

function readBorderContrast(target: HTMLElement): number | null {
  const subject = subjectOf(target);

  return contrastOver(getComputedStyle(subject).borderTopColor, subject);
}

function readHeight(target: HTMLElement): string {
  return px(subjectOf(target).getBoundingClientRect().height);
}

function readIconSize(target: HTMLElement): string {
  const icon = target.querySelector("[data-icon-root]") ?? subjectOf(target);

  return px(icon.getBoundingClientRect().width);
}

function readFont(target: HTMLElement): string {
  const style = getComputedStyle(subjectOf(target));

  return `${px(Number.parseFloat(style.fontSize))} on ${Math.round(Number.parseFloat(style.lineHeight))}`;
}

function readWeight(target: HTMLElement): string {
  return getComputedStyle(subjectOf(target)).fontWeight;
}

function readGap(target: HTMLElement): string {
  return px(Number.parseFloat(getComputedStyle(subjectOf(target)).columnGap));
}

function readRadius(target: HTMLElement): string {
  const radius = Number.parseFloat(
    getComputedStyle(subjectOf(target)).borderTopLeftRadius,
  );

  return radius > 999 ? "full" : px(radius);
}

function readToken(target: HTMLElement): string {
  return getComputedStyle(target)
    .getPropertyValue(target.dataset.token ?? "")
    .trim();
}

function readMilliseconds(target: HTMLElement): number {
  const value = readToken(target);
  const amount = Number.parseFloat(value);

  return value.endsWith("ms") ? amount : amount * 1000;
}

interface HitArea {
  box: readonly [number, number];
  hit: readonly [number, number];
  inset: readonly [number, number, number, number];
}

function readHitArea(target: HTMLElement): HitArea {
  const subject = subjectOf(target);
  const rect = subject.getBoundingClientRect();
  const after = getComputedStyle(subject, "::after");
  const hasArea = after.content !== "none" && after.position === "absolute";
  const edge = (value: string) => (hasArea ? Number.parseFloat(value) || 0 : 0);

  const inset = [
    edge(after.top),
    edge(after.right),
    edge(after.bottom),
    edge(after.left),
  ] as const;

  return {
    box: [rect.width, rect.height],
    hit: [rect.width - inset[1] - inset[3], rect.height - inset[0] - inset[2]],
    inset,
  };
}

function Reading({ children }: { children: ReactNode }) {
  return (
    <span className="font-mono text-2xs text-muted-foreground tabular-nums">
      {children}
    </span>
  );
}

/** Draws its one child and a number read from it underneath. */
function Measure({
  read,
  children,
}: {
  read: (target: HTMLElement) => string;
  children: ReactNode;
}) {
  const [ref, value] = useReading(read);

  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <div ref={ref} className="inline-flex max-w-full">
        {children}
      </div>
      <Reading>{value ?? "measuring"}</Reading>
    </div>
  );
}

function Ratio({ value, minimum }: { value: number | null; minimum: number }) {
  if (value === null) return <Reading>not measured</Reading>;
  const shown = Math.floor(value * 10) / 10;

  return value >= minimum ? (
    <Reading>{shown.toFixed(1)}:1</Reading>
  ) : (
    <span className="font-mono text-2xs text-destructive-text tabular-nums">
      {shown.toFixed(1)}:1, under {minimum}
    </span>
  );
}

function ContrastOf({
  read,
  minimum,
  children,
}: {
  read: (target: HTMLElement) => number | null;
  minimum: number;
  children: ReactNode;
}) {
  const [ref, value] = useReading(read);

  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <div ref={ref} className="inline-flex max-w-full">
        {children}
      </div>
      <Ratio value={value} minimum={minimum} />
    </div>
  );
}

function Token({ children }: { children: ReactNode }) {
  return (
    <code className="font-mono text-xs break-words text-foreground">
      {children}
    </code>
  );
}

function Panel({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-2xl border border-border p-5 max-md:p-4",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A name, the class to type and when to use it, under a specimen. */
function Role({
  name,
  token,
  use,
  children,
}: {
  name: string;
  token: ReactNode;
  use: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {children}
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{name}</span>
        <Token>{token}</Token>
        <span className="text-xs text-muted-foreground">{use}</span>
      </div>
    </div>
  );
}

const DEVICES = [
  { label: "Mouse", force: undefined },
  { label: "Touch", force: "touch" },
  { label: "Phone", force: "touch phone" },
] as const;

interface DeviceRow {
  name: string;
  token: string;
  use?: string;
  read: (target: HTMLElement) => string;
  specimen: ReactNode;
}

/**
 * The same specimen once per input, measured in each. It ignores the device
 * chosen at the top, so mouse and touch always sit side by side.
 */
function DeviceTable({ rows }: { rows: readonly DeviceRow[] }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-border">
      <div className="grid min-w-2xl grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]">
        <span className="px-4 py-2 text-xs text-muted-foreground">Use</span>
        {DEVICES.map((device) => (
          <span
            key={device.label}
            className="px-4 py-2 text-xs text-muted-foreground"
          >
            {device.label}
          </span>
        ))}
        {rows.map((row) => (
          <div
            key={`${row.name}-${row.token}`}
            className="col-span-4 grid grid-cols-subgrid items-center border-t border-border-hairline"
          >
            <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
              <span className="text-sm text-foreground">{row.name}</span>
              <Token>{row.token}</Token>
              {row.use === undefined ? null : (
                <span className="text-xs text-muted-foreground">{row.use}</span>
              )}
            </div>
            {DEVICES.map((device) => (
              <div
                key={device.label}
                data-force={device.force}
                className="min-w-0 px-4 py-3"
              >
                <Measure read={row.read}>{row.specimen}</Measure>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function BulletList({
  title,
  items,
}: {
  title: string;
  items: readonly ReactNode[];
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <ul className="flex list-disc flex-col gap-1 pl-4 text-sm text-muted-foreground">
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

const SURFACES = [
  {
    name: "Window backdrop",
    fill: "bg-(--window-backdrop)",
    use: "Title bar and navigation rail, behind the main card. Desktop only.",
  },
  {
    name: "Sidebar",
    fill: "bg-sidebar",
    use: "The chat list and other side lists.",
  },
  {
    name: "Background",
    fill: "bg-background",
    use: "The main card: chats, pages and settings.",
  },
  {
    name: "Navigation and account bars",
    fill: "bg-(--rail-track)",
    use: "The sidebar tool strip and account footer share this surface.",
  },
  {
    name: "Selected chat",
    fill: "bg-(--sidebar-selected)",
    use: "The current conversation in the sidebar.",
  },
  {
    name: "Chat controls",
    fill: "bg-(--material-panel)",
    use: "The actions beside the conversation title.",
  },
  {
    name: "Composer",
    fill: "bg-(--material-composer)",
    use: "The follow-up input below the conversation.",
  },
  {
    name: "User message",
    fill: "bg-surface-recessed dark:bg-secondary",
    use: "A sent message above the assistant reply.",
  },
  {
    name: "Inline code",
    fill: "bg-(--material-code)",
    use: "A code span inside a reply.",
  },
  {
    name: "Find",
    fill: "bg-popover",
    use: "Desktop Find receives the active window’s popover color.",
  },
  {
    name: "Card",
    fill: "bg-card",
    use: "Cards on a page. Same color as the background; a border and shadow lift it.",
  },
  {
    name: "Recessed",
    fill: "bg-surface-recessed",
    use: "Sunken wells: code blocks, segmented tracks, recessed cards.",
  },
  {
    name: "Raised",
    fill: "bg-surface-raised",
    use: "A faint lift: outline buttons, drop zones.",
  },
  {
    name: "Menu material",
    fill: "bg-(--material-raised)",
    use: "Menus, popovers and tooltips. Translucent, with a blur behind.",
  },
  {
    name: "Elevated",
    fill: "bg-surface-elevated",
    use: "Dialogs, alert dialogs and sheets. Lighter than the page in dark.",
  },
] as const;

const FILLS = [
  {
    name: "Secondary",
    fill: "bg-secondary",
    use: "The secondary button and secondary pills.",
  },
  {
    name: "Muted",
    fill: "bg-muted",
    use: "The secondary button under the pointer.",
  },
  {
    name: "Accent fill",
    fill: "bg-accent",
    use: "A quiet fill equal to secondary. Not the accent color.",
  },
] as const;

function SurfaceSwatch({
  step,
  name,
  fill,
  use,
}: {
  step?: number;
  name: string;
  fill: string;
  use: string;
}) {
  return (
    <Role
      name={step === undefined ? name : `${step}. ${name}`}
      token={fill}
      use={use}
    >
      <div
        className={cn("h-14 w-full rounded-xl border border-border", fill)}
      />
    </Role>
  );
}

const TEXT_TIERS = [
  {
    token: "text-foreground",
    sample: "Fix flaky login test",
    use: "Body text, titles and labels.",
  },
  {
    token: "text-readback-foreground",
    sample: "Read 3 files in src/auth",
    use: "Settled agent work in a finished turn.",
  },
  {
    token: "text-muted-foreground",
    sample: "Running on Mac Studio",
    use: "Secondary text: descriptions, meta, placeholders.",
  },
  {
    token: "text-subtle-foreground",
    sample: "2 min ago",
    use: "Tertiary text: times, shortcuts, counts.",
  },
] as const;

function TextTierRow({
  token,
  sample,
  use,
}: {
  token: string;
  sample: string;
  use: string;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-4 border-t border-border-hairline py-3 first:border-t-0 first:pt-0">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className={cn("truncate text-sm", token)}>{sample}</span>
        <Token>{token}</Token>
        <span className="text-xs text-muted-foreground">{use}</span>
      </div>
      {(["bg-background", "bg-sidebar"] as const).map((surface) => (
        <div
          key={surface}
          className="flex flex-col items-start gap-1 rounded-lg border border-border-hairline p-2"
        >
          <span className="text-2xs text-muted-foreground">
            {surface === "bg-background" ? "Background" : "Sidebar"}
          </span>
          <ContrastOf read={readTextContrast} minimum={4.5}>
            <span
              className={cn("rounded-md px-2 py-0.5 text-sm", surface, token)}
            >
              Aa
            </span>
          </ContrastOf>
        </div>
      ))}
    </div>
  );
}

const LINES = [
  {
    name: "Hairline",
    token: "border-border-hairline",
    use: "Dividers inside menus, lists and cards.",
    minimum: 1,
  },
  {
    name: "Seam",
    token: "border-border-seam",
    use: "Seams between app regions: header, sidebar, split panes.",
    minimum: 1,
  },
  {
    name: "Border",
    token: "border-border",
    use: "Cards, outline buttons and tables. A bare border class uses it.",
    minimum: 1,
  },
  {
    name: "Input",
    token: "border-input",
    use: "Fields, checkboxes and radios. It must keep 3:1.",
    minimum: 3,
  },
] as const;

interface StatusSet {
  name: string;
  tone: StatusTone;
  fill: string;
  text: string;
  tint: string;
  badge: string;
  heading: string;
  message: string;
}

const STATUS_SETS: readonly StatusSet[] = [
  {
    name: "Error",
    tone: "error",
    fill: "bg-destructive",
    text: "text-destructive-text",
    tint: "bg-destructive/8",
    badge: "Failed",
    heading: "Push failed.",
    message: "origin rejected feat/login-redirect.",
  },
  {
    name: "Warning",
    tone: "warning",
    fill: "bg-status-needs-you",
    text: "text-status-needs-you-text",
    tint: "bg-surface-attention",
    badge: "Stale",
    heading: "Behind main.",
    message: "12 commits since this branch started.",
  },
  {
    name: "Result",
    tone: "result",
    fill: "bg-success",
    text: "text-success-foreground",
    tint: "bg-success/8",
    badge: "Merged",
    heading: "Tests passed.",
    message: "142 of 142 on Mac Studio.",
  },
];

function StatusColumn({ set }: { set: StatusSet }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <StatusDot tone={set.tone} />
        <span className="text-sm font-medium text-foreground">{set.name}</span>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">Fill</dt>
        <dd className="flex min-w-0 items-center gap-2">
          <span className={cn("size-3 shrink-0 rounded-sm", set.fill)} />
          <Token>{set.fill}</Token>
        </dd>
        <dt className="text-muted-foreground">Text</dt>
        <dd>
          <Token>{set.text}</Token>
        </dd>
        <dt className="text-muted-foreground">Tint</dt>
        <dd>
          <Token>{set.tint}</Token>
        </dd>
      </dl>
      <Notice tone={set.tone} heading={set.heading}>
        {set.message}
      </Notice>
      <ContrastOf read={readTextContrast} minimum={4.5}>
        <StatusBadge tone={set.tone}>{set.badge}</StatusBadge>
      </ContrastOf>
    </div>
  );
}

function AttentionColumn() {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="size-2 rounded-full bg-attention" />
        <span className="text-sm font-medium text-foreground">Attention</span>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">Fill</dt>
        <dd className="flex min-w-0 items-center gap-2">
          <span className="size-3 shrink-0 rounded-sm bg-attention" />
          <Token>bg-attention</Token>
        </dd>
        <dt className="text-muted-foreground">Text</dt>
        <dd>
          <Token>text-attention-text</Token>
        </dd>
        <dt className="text-muted-foreground">Tint</dt>
        <dd>
          <Token>bg-surface-attention</Token>
        </dd>
      </dl>
      <ContrastOf read={readTextContrast} minimum={4.5}>
        <span className="rounded-xl bg-surface-attention px-2.5 py-1.5 text-xs text-attention-text">
          Omnyo 1.0.369 is ready to install.
        </span>
      </ContrastOf>
      <span className="text-xs text-muted-foreground">
        Work that waits on you: the amber count on the rail, an update row.
      </span>
    </div>
  );
}

const TINTS = [
  {
    token: "text-diff-added",
    sample: "+ 24 lines",
    use: "Added lines in a diff.",
  },
  {
    token: "text-diff-removed",
    sample: "− 9 lines",
    use: "Removed lines in a diff.",
  },
  {
    token: "text-timeline-accent",
    sample: "Waiting for you",
    use: "The one tint in the chat timeline.",
  },
  {
    token: "text-file-accent",
    sample: "src/auth/session.ts",
    use: "File names that open a file.",
  },
  {
    token: "text-pr-merged",
    sample: "Merged #182",
    use: "A merged pull request.",
  },
] as const;

export function Color() {
  return (
    <CatalogPage id="color">
      <Section
        title="Platform icons and notifications"
        note="Switch palettes to compare text, icon contrast and the floating surface."
      >
        <Stage>
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-3 rounded-xl bg-(--rail-track) p-2 text-(--chrome-foreground)">
              {(["darwin", "linux", "win32"] as const).map((platform) => (
                <span
                  key={platform}
                  className="inline-flex items-center gap-1.5 text-xs"
                >
                  <MachinePlatformIcon platform={platform} className="size-4" />
                  {PLATFORM_LABELS[platform]}
                </span>
              ))}
            </div>
            <GlassToast className="inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm text-foreground">
              <Icon name="Check" className="size-4 text-success-foreground" />
              Changes saved
            </GlassToast>
          </div>
        </Stage>
      </Section>
      <Section
        title="Surfaces"
        note="From the back of the window to the front. Pick by role, not by how light it looks: the same class gives the right value in both themes."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            {SURFACES.map((surface, index) => (
              <SurfaceSwatch key={surface.fill} step={index + 1} {...surface} />
            ))}
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Fills"
        note="Quiet fills for controls. Hover and pressed fills are on the States page."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            {FILLS.map((fill) => (
              <SurfaceSwatch key={fill.fill} {...fill} />
            ))}
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Text"
        note="Four tiers. The numbers are measured from this page. Body text needs 4.5:1. On a filled surface, such as the sidebar, a hover fill or a menu, muted and subtle switch to stronger values by themselves."
      >
        <Stage>
          <div className="flex flex-col">
            {TEXT_TIERS.map((tier) => (
              <TextTierRow key={tier.token} {...tier} />
            ))}
          </div>
        </Stage>
      </Section>
      <Section
        title="Borders"
        note="Measured against the surface. Only the field outline has to reach 3:1; the others are quiet on purpose."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            {LINES.map((line) => (
              <Role
                key={line.token}
                name={line.name}
                token={line.token}
                use={line.use}
              >
                <ContrastOf read={readBorderContrast} minimum={line.minimum}>
                  <div
                    className={cn("h-10 w-28 rounded-lg border", line.token)}
                  />
                </ContrastOf>
              </Role>
            ))}
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Status"
        note="Each status has a fill for dots and marks, a text color for words, and a tint for the surface behind them. Use the three together. The number is the badge text on its tint."
      >
        <Stage>
          <SpecimenGrid minWidth="11rem">
            {STATUS_SETS.map((set) => (
              <StatusColumn key={set.tone} set={set} />
            ))}
            <AttentionColumn />
          </SpecimenGrid>
        </Stage>
        <Stage className="flex flex-col gap-3">
          <span className="text-sm font-medium text-foreground">
            Pairs that look right and are not
          </span>
          <SpecimenGrid minWidth="11rem">
            <Specimen label="text-destructive-text: error words">
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="text-sm text-destructive-text">
                  Could not reach Mac Studio
                </span>
              </ContrastOf>
            </Specimen>
            <Specimen label="bg-destructive: fills only, never text">
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="text-sm text-(--destructive)">
                  Could not reach Mac Studio
                </span>
              </ContrastOf>
            </Specimen>
            <Specimen label="text-success-foreground: green words on a page">
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="text-sm text-success-foreground">
                  Deployed to staging
                </span>
              </ContrastOf>
            </Specimen>
          </SpecimenGrid>
          <span className="text-xs text-muted-foreground">
            text-success-foreground is green text for a page, not text to put on
            bg-success. The destructive fill is too dark for text in the dark
            theme; that is why text-destructive-text exists.
          </span>
        </Stage>
      </Section>
      <Section
        title="Other tints"
        note="A few roles keep their own hue. Use them only for the role named."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            {TINTS.map((tint) => (
              <Role
                key={tint.token}
                name={tint.sample}
                token={tint.token}
                use={tint.use}
              >
                <ContrastOf read={readTextContrast} minimum={4.5}>
                  <span className={cn("font-mono text-sm", tint.token)}>
                    {tint.sample}
                  </span>
                </ContrastOf>
              </Role>
            ))}
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Selection"
        note="What is chosen right now. Each role has its own fill, so a selected row and a pressed button never look alike by accident."
      >
        <Stage>
          <SpecimenGrid minWidth="11rem">
            <Role
              name="Selected row"
              token="SIDEBAR_ROW_SELECTED_STATE_CLASS"
              use="The open chat in a list. It turns to the keyboard selection while the list has focus."
            >
              <div className="flex w-full flex-col gap-0.5 rounded-xl bg-sidebar p-1">
                <SidebarRow label="Fix flaky login test" selected />
                <SidebarRow label="Bump Electron to 39" />
              </div>
            </Role>
            <Role
              name="Keyboard selection"
              token="bg-(--system-selection)"
              use="The same row while its list has keyboard focus in the front window."
            >
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="rounded-row bg-(--system-selection) px-2 py-1 text-sm text-(--system-selection-foreground)">
                  Fix flaky login test
                </span>
              </ContrastOf>
            </Role>
            <Role
              name="Chosen tile"
              token="bg-surface-selected border-surface-selected-border"
              use="A chosen tile or answer: browser import tiles, Decision view options."
            >
              <div className="grid w-full grid-cols-2 gap-2 text-sm">
                <div className="rounded-xl border border-surface-selected-border bg-surface-selected p-2.5 text-foreground">
                  Chrome
                </div>
                <div className="rounded-xl border border-border p-2.5 text-foreground">
                  Safari
                </div>
              </div>
            </Role>
            <Role
              name="Toggled on"
              token='aria-pressed="true"'
              use="A ghost button that stays on. The fill is bg-state-active."
            >
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Pin chat"
                  aria-pressed="true"
                >
                  <Icon name="Pin" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Show terminal"
                  aria-pressed="false"
                >
                  <Icon name="Terminal" aria-hidden="true" />
                </Button>
              </div>
            </Role>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Accent"
        note="Checked controls, menu highlights and focus rings use the system accent. On macOS it follows the accent color in System Settings; under Multicolor it is Omnyo ink. Nothing else is tinted by it."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Role
              name="Checked"
              token="bg-(--system-accent)"
              use="Checkbox, switch and radio when on."
            >
              <div className="flex items-center gap-3">
                <Checkbox defaultChecked aria-label="Run tests before push" />
                <LiveSwitch label="Show archived chats" initial />
                <RadioGroup defaultValue="main" aria-label="Base branch">
                  <RadioGroupItem value="main" aria-label="main" />
                </RadioGroup>
              </div>
            </Role>
            <Role
              name="Primary action"
              token="bg-control-primary"
              use="The default button. Ink, not the system accent."
            >
              <Button>Push branch</Button>
            </Role>
            <Role
              name="Focus ring"
              token="outline-ring"
              use="Keyboard focus. See States."
            >
              <Force state="focus">
                <Button variant="outline">Open in</Button>
              </Force>
            </Role>
          </SpecimenGrid>
        </Stage>
      </Section>
    </CatalogPage>
  );
}

function SidebarRow({
  label,
  selected = false,
  disabled = false,
}: {
  label: string;
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={cn(
        PROJECT_LIST_ACTION_BUTTON_CLASS,
        selected && SIDEBAR_ROW_SELECTED_STATE_CLASS,
      )}
    >
      <Icon name="MessageSquare" aria-hidden="true" className="size-4" />
      <span className="truncate">{label}</span>
    </button>
  );
}

function LiveSwitch({
  label,
  initial = false,
}: {
  label: string;
  initial?: boolean;
}) {
  const [checked, setChecked] = useState(initial);

  return (
    <Switch checked={checked} onCheckedChange={setChecked} aria-label={label} />
  );
}

const TYPE_SCALE = [
  {
    token: "text-display",
    name: "Display",
    use: "The one heading on Home and onboarding.",
  },
  {
    token: "text-lead",
    name: "Lead",
    use: "The new chat prompt and lead paragraphs in Markdown.",
  },
  {
    token: "text-base",
    name: "Base",
    use: "Titles of cards and dialogs.",
  },
  {
    token: "text-sm",
    name: "Small",
    use: "The default for the app: buttons, menus, rows, fields.",
  },
  {
    token: "text-xs",
    name: "Extra small",
    use: "Second lines, descriptions, notices, badges.",
  },
  {
    token: "text-caption",
    name: "Caption",
    use: "Tooltips, menu section labels, rail captions. Never in a tier lighter than subtle.",
  },
  {
    token: "text-2xs",
    name: "Tiny",
    use: "Counts and file sizes on chips.",
  },
] as const;

const TYPE_ROWS: readonly DeviceRow[] = TYPE_SCALE.map((size) => ({
  name: size.name,
  token: size.token,
  use: size.use,
  read: readFont,
  specimen: <span className={cn(size.token, "text-foreground")}>Aa</span>,
}));

const WEIGHTS = [
  {
    token: "font-normal",
    use: "Body text and most labels, including buttons on desktop.",
  },
  {
    token: "font-medium",
    use: "Labels that need weight: notice headings, badges, buttons on touch.",
  },
  {
    token: "font-semibold",
    use: "Headings and menu section labels.",
  },
] as const;

export function Type() {
  return (
    <CatalogPage id="type">
      <Section
        title="Scale"
        note="Measured live, in pixels on line height. Desktop text is dense: 13 px is the default. On touch and on phones some sizes grow by themselves, so never set a size per device."
      >
        <DeviceTable rows={TYPE_ROWS} />
        <span className="text-xs text-muted-foreground">
          Chat messages use text-prose, which is the base size with a looser
          line height. text-lg, text-xl and text-2xl are Tailwind defaults and
          are not part of this scale.
        </span>
      </Section>
      <Section
        title="Weights"
        note="Three weights. Bold is not used for UI text."
      >
        <Stage>
          <SpecimenGrid minWidth="10rem">
            {WEIGHTS.map((weight) => (
              <Role
                key={weight.token}
                name=""
                token={weight.token}
                use={weight.use}
              >
                <Measure read={readWeight}>
                  <span
                    className={cn("text-base text-foreground", weight.token)}
                  >
                    Review changes
                  </span>
                </Measure>
              </Role>
            ))}
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Families"
        note="The system font everywhere, and a monospace for anything a person might type or copy."
      >
        <Stage>
          <SpecimenGrid minWidth="10rem">
            <Role
              name="Sans"
              token="font-sans"
              use="Everything, by default. You do not need to write it."
            >
              <span className="text-sm text-foreground">Ready to archive</span>
            </Role>
            <Role
              name="Mono"
              token="font-mono"
              use="Code, paths, branch names, commands and ids."
            >
              <span className="font-mono text-sm text-foreground">
                feat/login-redirect
              </span>
            </Role>
            <Role
              name="Tabular numbers"
              token="tabular-nums"
              use="Counts and times that change, so the digits do not jump."
            >
              <span className="text-sm text-foreground tabular-nums">
                1:08 · 11:42
              </span>
            </Role>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Secondary text uses a token, never opacity"
        note="Muted and subtle are tuned to pass 4.5:1 on every surface. An opacity on a text color drops below it. Opacity is fine on icons, which need 3:1."
      >
        <Stage>
          <SpecimenGrid minWidth="10rem">
            <Specimen label="Do: text-muted-foreground">
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="text-sm text-muted-foreground">
                  Running on Mac Studio
                </span>
              </ContrastOf>
            </Specimen>
            <Specimen label="Do: text-subtle-foreground">
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="text-sm text-subtle-foreground">
                  2 min ago
                </span>
              </ContrastOf>
            </Specimen>
            <Specimen label="Do not: text-foreground/50">
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="text-sm text-foreground/50">
                  Running on Mac Studio
                </span>
              </ContrastOf>
            </Specimen>
            <Specimen label="Do not: text-subtle-foreground/75">
              <ContrastOf read={readTextContrast} minimum={4.5}>
                <span className="text-sm text-subtle-foreground/75">
                  2 min ago
                </span>
              </ContrastOf>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Growing on phones"
        note="On a phone, which is a touch screen under 768 px wide, 2xs, xs, sm and base grow. Any touch screen moves base to 16 px. Fields never go under 16 px, so iOS does not zoom when one gets focus. When one element should grow beyond that, use these constants."
      >
        <Facts
          columns={["Constant", "Classes", "Use"]}
          rows={[
            [
              <Token key="base">COARSE_POINTER_TEXT_BASE_CLASS</Token>,
              COARSE_POINTER_TEXT_BASE_CLASS,
              "Small text that should step up to base on any touch screen, as a field does.",
            ],
            [
              <Token key="sm">COARSE_POINTER_TEXT_SM_CLASS</Token>,
              COARSE_POINTER_TEXT_SM_CLASS,
              "Extra small text that should step up to sm on a phone.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

const HEIGHT_ROWS: readonly DeviceRow[] = [
  {
    name: "Button, large",
    token: 'size="lg"',
    read: readHeight,
    specimen: <Button size="lg">Get started</Button>,
  },
  {
    name: "Button",
    token: 'size="default"',
    read: readHeight,
    specimen: <Button>Push</Button>,
  },
  {
    name: "Button, small",
    token: 'size="sm"',
    read: readHeight,
    specimen: <Button size="sm">Push</Button>,
  },
  {
    name: "Button, extra small",
    token: 'size="xs"',
    use: "Inside a list row.",
    read: readHeight,
    specimen: (
      <Button size="xs" variant="soft">
        Restart
      </Button>
    ),
  },
  {
    name: "Icon button",
    token: 'size="icon"',
    read: readHeight,
    specimen: (
      <Button size="icon" variant="outline" aria-label="New chat">
        <Icon name="Plus" aria-hidden="true" />
      </Button>
    ),
  },
  {
    name: "Text field",
    token: "Input",
    read: readHeight,
    specimen: (
      <Input aria-label="Branch" defaultValue="main" className="w-28" />
    ),
  },
  {
    name: "Select",
    token: "SelectTrigger",
    read: readHeight,
    specimen: (
      <Select defaultValue="main">
        <SelectTrigger aria-label="Base branch" className="w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="main">main</SelectItem>
          <SelectItem value="develop">develop</SelectItem>
        </SelectContent>
      </Select>
    ),
  },
  {
    name: "Segmented control",
    token: 'size="default"',
    read: readHeight,
    specimen: <PanelSwitch />,
  },
  {
    name: "Sidebar row",
    token: "COARSE_POINTER_ROW_HEIGHT_CLASS",
    read: readHeight,
    specimen: (
      <div className="w-36 rounded-row bg-sidebar">
        <SidebarRow label="Fix flaky login test" />
      </div>
    ),
  },
  {
    name: "Menu row",
    token: "MENU_ITEM_BASE_CLASS",
    use: "A menu on a desktop or tablet. A phone opens menus as sheets.",
    read: readHeight,
    specimen: <div className={cn(MENU_ITEM_BASE_CLASS, "w-32")}>Rename</div>,
  },
  {
    name: "Sheet row",
    token: "MENU_COMPACT_ITEM_BASE_CLASS",
    use: "A menu shown as a sheet on a phone.",
    read: readHeight,
    specimen: (
      <div className={cn(MENU_COMPACT_ITEM_BASE_CLASS, "w-32")}>Rename</div>
    ),
  },
];

function PanelSwitch({ size = "default" }: { size?: "default" | "sm" }) {
  const [value, setValue] = useState<"chat" | "diff">("chat");

  return (
    <SegmentedControl
      ariaLabel="Panel"
      size={size}
      value={value}
      onValueChange={setValue}
      options={[
        { value: "chat", label: "Chat" },
        { value: "diff", label: "Diff" },
      ]}
    />
  );
}

function HitSpecimen({ children }: { children: ReactNode }) {
  const [ref, area] = useReading(readHitArea);

  return (
    <div className="flex flex-col items-start gap-5">
      <div ref={ref} className="relative inline-flex">
        {children}
        {area === null ? null : (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute rounded-md border border-dashed border-input"
            style={{
              top: area.inset[0],
              right: area.inset[1],
              bottom: area.inset[2],
              left: area.inset[3],
            }}
          />
        )}
      </div>
      <Reading>
        {area === null
          ? "measuring"
          : `${Math.round(area.box[0])} × ${Math.round(area.box[1])} drawn, ${Math.round(area.hit[0])} × ${Math.round(area.hit[1])} hit`}
      </Reading>
    </div>
  );
}

const HIT_ROWS = [
  {
    name: "Checkbox",
    specimen: <Checkbox defaultChecked aria-label="Run tests before push" />,
  },
  {
    name: "Radio",
    specimen: (
      <RadioGroup defaultValue="main" aria-label="Base branch">
        <HitSpecimen>
          <RadioGroupItem value="main" aria-label="main" />
        </HitSpecimen>
      </RadioGroup>
    ),
    wrapped: true,
  },
  {
    name: "Switch",
    specimen: <LiveSwitch label="Show archived chats" initial />,
  },
] as const;

const ICON_ROWS: readonly DeviceRow[] = [
  {
    name: "Icon",
    token: "COARSE_POINTER_ICON_SIZE_CLASS",
    use: "An icon beside text in a row or header.",
    read: readIconSize,
    specimen: (
      <Icon
        name="GitBranch"
        aria-hidden="true"
        className={COARSE_POINTER_ICON_SIZE_CLASS}
      />
    ),
  },
  {
    name: "Compact icon",
    token: "COARSE_POINTER_COMPACT_ICON_SIZE_CLASS",
    use: "An icon in dense chrome, such as a chip.",
    read: readIconSize,
    specimen: (
      <Icon
        name="File"
        aria-hidden="true"
        className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
      />
    ),
  },
  {
    name: "Icon in a button",
    token: "Button",
    use: "Set by the button. Do not size it yourself.",
    read: readIconSize,
    specimen: (
      <Button size="sm" variant="outline">
        <Icon name="GitBranch" aria-hidden="true" />
        Branch
      </Button>
    ),
  },
  {
    name: "Icon in an extra small button",
    token: 'size="xs"',
    read: readIconSize,
    specimen: (
      <Button size="xs" variant="soft">
        <Icon name="Plus" aria-hidden="true" />
        Add
      </Button>
    ),
  },
  {
    name: "Status dot",
    token: "COARSE_POINTER_DOT_SIZE_CLASS",
    read: readIconSize,
    specimen: (
      <span
        className={cn(COARSE_POINTER_DOT_SIZE_CLASS, "rounded-full bg-success")}
      />
    ),
  },
];

const SPACING = [
  {
    token: "gap-0.5",
    use: "Segmented control track padding, between nav strip items.",
  },
  {
    token: "gap-1",
    use: "Icon and label in an extra small button; notice actions.",
  },
  {
    token: "gap-1.5",
    use: "Icon and label in a segmented control; status row meta.",
  },
  {
    token: "gap-2",
    use: "Icon and label in buttons, menu items and sidebar rows.",
  },
  { token: "gap-3", use: "Side padding of a default button (px-3)." },
  { token: "gap-4", use: "Padding inside a popover (p-4)." },
  { token: "gap-5", use: "Padding of a card header (p-5)." },
  { token: "gap-6", use: "Padding inside a dialog on desktop (p-6)." },
] as const;

const RADII = [
  { token: "rounded-sm", use: "Checkboxes and keycaps." },
  { token: "rounded-md", use: "Buttons, fields, select triggers, tooltips." },
  {
    token: "rounded-lg",
    use: "Menu items, select items, segmented tracks, drop zones.",
  },
  { token: "rounded-row", use: "Sidebar rows." },
  { token: "rounded-xl", use: "Menus, popovers, hover cards, notices." },
  { token: "rounded-2xl", use: "Cards, dialogs, sheets and the composer." },
  {
    token: "rounded-full",
    use: "Pills, badges, switches, radios, avatars, dots.",
  },
] as const;

export function SizeAndShape() {
  return (
    <CatalogPage id="size-and-shape">
      <Section
        title="Control heights"
        note="Every control is measured here in the three inputs. Mouse sizes are dense; touch grows them to be pressed with a finger, and a phone grows rows and fields further. Pick the control and size; never set a height yourself."
      >
        <DeviceTable rows={HEIGHT_ROWS} />
      </Section>
      <Section
        title="Hit areas"
        note="Small controls keep their drawn size and get a larger invisible hit area from an ::after box. The dashed line is that area, measured. Leave room around them on touch so hit areas do not overlap."
      >
        <div className="overflow-x-auto rounded-2xl border border-border">
          <div className="grid min-w-2xl grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]">
            <span className="px-4 py-2 text-xs text-muted-foreground">
              Control
            </span>
            {DEVICES.map((device) => (
              <span
                key={device.label}
                className="px-4 py-2 text-xs text-muted-foreground"
              >
                {device.label}
              </span>
            ))}
            {HIT_ROWS.map((row) => (
              <div
                key={row.name}
                className="col-span-4 grid grid-cols-subgrid items-center border-t border-border-hairline"
              >
                <span className="px-4 py-4 text-sm text-foreground">
                  {row.name}
                </span>
                {DEVICES.map((device) => (
                  <div
                    key={device.label}
                    data-force={device.force}
                    className="min-w-0 px-4 py-4"
                  >
                    {"wrapped" in row ? (
                      row.specimen
                    ) : (
                      <HitSpecimen>{row.specimen}</HitSpecimen>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </Section>
      <Section
        title="Icons"
        note="16 px beside text, 14 px in dense chrome, 20 px on a phone. Buttons size their own icons."
      >
        <DeviceTable rows={ICON_ROWS} />
      </Section>
      <Section
        title="Spacing"
        note="One step is 4 px, and the number in a class counts steps: gap-2 is 8 px, gap-0.5 is 2 px. These are the steps the shared components use."
      >
        <Panel>
          <div className="flex flex-col">
            {SPACING.map((step) => (
              <div
                key={step.token}
                className="grid grid-cols-[7rem_6rem_minmax(0,1fr)] items-center gap-4 border-t border-border-hairline py-2.5 first:border-t-0 first:pt-0 last:pb-0"
              >
                <Token>{step.token}</Token>
                <Measure read={readGap}>
                  <div className={cn("flex", step.token)}>
                    <span className="size-4 rounded-sm border border-border bg-muted" />
                    <span className="size-4 rounded-sm border border-border bg-muted" />
                  </div>
                </Measure>
                <span className="text-xs text-muted-foreground">
                  {step.use}
                </span>
              </div>
            ))}
          </div>
        </Panel>
      </Section>
      <Section
        title="Radius"
        note="Bigger things get rounder corners. Match the radius to what the element is, not to its size on screen."
      >
        <Panel>
          <SpecimenGrid minWidth="8rem">
            {RADII.map((radius) => (
              <Role
                key={radius.token}
                name=""
                token={radius.token}
                use={radius.use}
              >
                <Measure read={readRadius}>
                  <div
                    className={cn(
                      "size-16 border border-border bg-surface-raised",
                      radius.token,
                    )}
                  />
                </Measure>
              </Role>
            ))}
          </SpecimenGrid>
        </Panel>
      </Section>
    </CatalogPage>
  );
}

const SHADOWS = [
  {
    token: "shadow-control",
    use: "Outline and destructive buttons, the segmented control thumb.",
    specimen: "h-7 w-20 rounded-md border border-border bg-surface-raised",
  },
  {
    token: "shadow-control-primary",
    use: "The default button only.",
    specimen: "h-7 w-20 rounded-md bg-control-primary",
  },
  {
    token: "shadow-xs",
    use: "Checkboxes and radios.",
    specimen: "size-4 rounded-sm border border-input bg-background",
  },
  {
    token: "shadow-card",
    use: "Cards, with border-border.",
    specimen: "h-14 w-full rounded-2xl border border-border bg-card",
  },
  {
    token: "shadow-card-hover",
    use: "A clickable card under the pointer. CARD_LIFT_CLASS fades it in.",
    specimen: "h-14 w-full rounded-2xl border border-input bg-card",
  },
  {
    token: "shadow-lift",
    use: "Things stacked on the composer: queued messages, the working tab. It casts upward.",
    specimen: "h-14 w-full rounded-2xl bg-surface-raised-solid",
  },
  {
    token: "shadow-(--material-shadow-raised)",
    use: "Menus, popovers, tooltips and hover cards.",
    specimen: "h-14 w-full rounded-xl bg-(--material-raised)",
  },
  {
    token: "shadow-(--material-shadow-float)",
    use: "Dialogs, alert dialogs and sheets.",
    specimen: "h-14 w-full rounded-2xl bg-surface-elevated",
  },
] as const;

const SHADOW_CLASS: Record<(typeof SHADOWS)[number]["token"], string> = {
  "shadow-control": "shadow-control",
  "shadow-control-primary": "shadow-control-primary",
  "shadow-xs": "shadow-xs",
  "shadow-card": "shadow-card",
  "shadow-card-hover": "shadow-card-hover",
  "shadow-lift": "shadow-lift",
  "shadow-(--material-shadow-raised)": "shadow-(--material-shadow-raised)",
  "shadow-(--material-shadow-float)": "shadow-(--material-shadow-float)",
};

interface Layer {
  z: number;
  name: string;
  holds: string;
  source: string;
}

const LAYERS: readonly Layer[] = [
  {
    z: 100,
    name: "Skip link",
    holds: "Skip to main content, while it has focus. Split resize guides.",
    source: "AppShellFrame.tsx, split-resize-snap.ts",
  },
  {
    z: 95,
    name: "Shortcut editor",
    holds: "The popup that changes a keyboard shortcut.",
    source: "AppCommandShortcutOverlay.tsx",
  },
  {
    z: 90,
    name: "Shortcut overlay",
    holds: "Shortcut badges and the shortcut sheet drawn over the app.",
    source: "AppCommandShortcutOverlay.tsx",
  },
  {
    z: 70,
    name: "Context menus",
    holds: "Right-click menus, so one opened inside a dialog shows above it.",
    source: "menu-styles.ts",
  },
  {
    z: APP_OVERLAY_LAYER.sharedPortaledOverlay,
    name: "Overlays",
    holds:
      "Dialogs, sheets, drawers, popovers, dropdown menus, selects, tooltips, hover cards. The command palette is a dialog.",
    source: "shared-ui z-50, APP_OVERLAY_LAYER.sharedPortaledOverlay",
  },
  {
    z: APP_OVERLAY_LAYER.toast,
    name: "Toasts",
    holds: "Below overlays, so an open dialog covers a toast.",
    source: "APP_OVERLAY_LAYER.toast",
  },
  {
    z: APP_OVERLAY_LAYER.mobileSidebarPanel,
    name: "Phone sidebar",
    holds: "The sidebar drawer on a phone, over its backdrop.",
    source: "APP_OVERLAY_LAYER.mobileSidebarPanel, mobileSidebarBackdrop",
  },
  {
    z: APP_OVERLAY_LAYER.compactSidebarTrigger,
    name: "Compact chrome",
    holds:
      "The sidebar buttons and the side panel shelf when it covers the page. They use 44 to 46.",
    source: "APP_OVERLAY_LAYER.sidebarTrigger … compactSidebarTrigger",
  },
  {
    z: APP_OVERLAY_LAYER.secondaryPanel,
    name: "Page",
    holds: "Everything else, including the side panel shelf at rest.",
    source: "APP_OVERLAY_LAYER.secondaryPanel",
  },
];

export function Elevation() {
  return (
    <CatalogPage id="elevation">
      <Section
        title="Shadows by role"
        note="Cards and menus are the same color as the page in light, so their edge and shadow are what lift them. Use a role first. The plain shadow-sm to shadow-xl scale is still used for floating chrome that has no role, such as the scroll-to-bottom button and the app update prompt."
      >
        <Stage>
          <SpecimenGrid minWidth="10rem">
            {SHADOWS.map((shadow) => (
              <Role
                key={shadow.token}
                name=""
                token={shadow.token}
                use={shadow.use}
              >
                <div className="flex h-20 w-full items-center justify-center">
                  <div
                    className={cn(shadow.specimen, SHADOW_CLASS[shadow.token])}
                  />
                </div>
              </Role>
            ))}
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Raised thumb and lit edge"
        note="A thumb on a track, such as the selected item in a navigation strip, takes shadow-thumb and omnyo-rim. The rim paints a hairline edge, bright where light enters at the top left. It needs a positioned element with a radius, which it inherits."
      >
        <Stage>
          <SpecimenGrid minWidth="10rem">
            <Role
              name=""
              token="shadow-thumb"
              use="Without the rim the edge goes soft in light."
            >
              <div className="w-full rounded-xl bg-(--rail-track) p-1">
                <div className="relative h-10 rounded-lg bg-(--rail-thumb) shadow-thumb" />
              </div>
            </Role>
            <Role
              name=""
              token="omnyo-rim relative shadow-thumb"
              use="The pairing the navigation strip uses."
            >
              <div className="w-full rounded-xl bg-(--rail-track) p-1">
                <div className="omnyo-rim relative h-10 rounded-lg bg-(--rail-thumb) shadow-thumb" />
              </div>
            </Role>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Materials"
        note="Menus and popovers are frosted: translucent, with a blur and a lift in saturation. With Reduce transparency or Increase contrast on, they turn solid. Dialogs and sheets are always solid."
      >
        <Stage>
          <div className="@container relative overflow-hidden rounded-xl bg-background p-4">
            <div aria-hidden="true" className="flex flex-col gap-1.5">
              {[
                "Fix flaky login test",
                "Bump Electron to 39",
                "Release notes for 1.0.369",
                "Retry the Windows build on runner 3",
                "Move session storage to SQLite",
                "Check disk space on the build Mac",
                "Rename the staging branch",
              ].map((title) => (
                <span
                  key={title}
                  className="flex items-center gap-2 text-sm text-foreground"
                >
                  <StatusDot tone="active" />
                  {title}
                </span>
              ))}
            </div>
            <div className="absolute inset-y-3 right-3 left-12 grid grid-cols-1 gap-3 @md:left-20 @md:grid-cols-2">
              <div
                className={cn(
                  MENU_CONTENT_BASE_CLASS,
                  "flex min-w-0 flex-col gap-1 p-3",
                )}
              >
                <span className="text-sm text-foreground">Menu material</span>
                <Token>MENU_CONTENT_BASE_CLASS</Token>
              </div>
              <div className="flex min-w-0 flex-col gap-1 rounded-2xl bg-surface-elevated p-3 shadow-(--material-shadow-float)">
                <span className="text-sm text-foreground">Dialog surface</span>
                <Token>bg-surface-elevated</Token>
              </div>
            </div>
          </div>
        </Stage>
      </Section>
      <Section
        title="Stacking order"
        note="What sits above what, from the code. Shared overlays already set their layer, so plugins never write a z-index for them. Inside a page, keep z-index local to the component."
      >
        <Panel className="p-0 max-md:p-0">
          <ol className="flex flex-col">
            {LAYERS.map((layer) => (
              <li
                key={layer.name}
                className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-4 border-t border-border-hairline px-5 py-3 first:border-t-0"
              >
                <span className="justify-self-start rounded-md bg-surface-recessed px-2 py-0.5 font-mono text-xs text-foreground tabular-nums">
                  {layer.z}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">
                    {layer.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {layer.holds}
                  </span>
                  <span className="font-mono text-2xs text-subtle-foreground">
                    {layer.source}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        </Panel>
      </Section>
    </CatalogPage>
  );
}

const STATE_LADDER_SURFACES = [
  { name: "Background", fill: "bg-background" },
  { name: "Sidebar", fill: "bg-sidebar" },
  { name: "Recessed", fill: "bg-surface-recessed" },
] as const;

function DraggingDropZone() {
  const [host, setHost] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const zone = host?.querySelector("label");

    if (zone === null || zone === undefined) return;
    const data = new DataTransfer();
    data.items.add(
      new File(["build log"], "build.log", { type: "text/plain" }),
    );
    zone.dispatchEvent(
      new DragEvent("dragenter", {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
      }),
    );
  }, [host]);

  return (
    <div ref={setHost} className="w-full">
      <FileDropZone
        file={null}
        onFileSelect={() => undefined}
        title="Drop a build log"
      />
    </div>
  );
}

function StateRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-3">
      {children}
      <span className="text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

export function States() {
  return (
    <CatalogPage id="states">
      <Section
        title="Hover and pressed fills"
        note="Hover adds bg-state-hover and pressed adds bg-state-active. Both are translucent ink, so one step reads the same on every surface. Components set them; reach for them only in your own row or tile."
      >
        <Stage>
          <div className="grid grid-cols-[6rem_repeat(3,minmax(0,1fr))] items-center gap-x-3 gap-y-2">
            <span />
            <Token>rest</Token>
            <Token>bg-state-hover</Token>
            <Token>bg-state-active</Token>
            {STATE_LADDER_SURFACES.map((surface) => (
              <div
                key={surface.fill}
                className="col-span-4 grid grid-cols-subgrid items-center"
              >
                <span className="text-xs text-muted-foreground">
                  {surface.name}
                </span>
                {(["", "bg-state-hover", "bg-state-active"] as const).map(
                  (state) => (
                    <div
                      key={state}
                      className={cn("rounded-lg p-1", surface.fill)}
                    >
                      <div
                        className={cn(
                          "h-7 rounded-md px-2 text-sm leading-7 text-foreground",
                          state,
                        )}
                      >
                        main
                      </div>
                    </div>
                  ),
                )}
              </div>
            ))}
          </div>
        </Stage>
      </Section>
      <Section
        title="Controls"
        note="Hover changes color over 150 ms. Pressed darkens at once under a mouse and scales to 0.97 on touch. Every state below is drawn by the control's own rules."
      >
        <Stage className="flex flex-col gap-5">
          {(["outline", "ghost", "soft"] as const).map((variant) => (
            <SpecimenGrid key={variant} minWidth="4.5rem">
              <Specimen label={variant}>
                <Button variant={variant}>Retry</Button>
              </Specimen>
              <Specimen label="Hover">
                <Force state="hover">
                  <Button variant={variant}>Retry</Button>
                </Force>
              </Specimen>
              <Specimen label="Pressed">
                <Force state={["hover", "active"]}>
                  <Button variant={variant}>Retry</Button>
                </Force>
              </Specimen>
              <Specimen label="Focus">
                <Force state="focus">
                  <Button variant={variant}>Retry</Button>
                </Force>
              </Specimen>
              <Specimen label="Disabled">
                <Button variant={variant} disabled>
                  Retry
                </Button>
              </Specimen>
            </SpecimenGrid>
          ))}
        </Stage>
      </Section>
      <Section
        title="Rows"
        note="List rows change at once, with no fade. The selected row keeps a neutral fill until its list has keyboard focus. Menu rows highlight in the system accent; see Dropdown menu."
      >
        <Stage surface="sidebar">
          <div className="flex max-w-sm flex-col gap-1">
            <StateRow label="Rest">
              <SidebarRow label="Bump Electron to 39" />
            </StateRow>
            <StateRow label="Hover">
              <Force state="hover">
                <SidebarRow label="Bump Electron to 39" />
              </Force>
            </StateRow>
            <StateRow label="Selected">
              <SidebarRow label="Fix flaky login test" selected />
            </StateRow>
            <StateRow label="Focus">
              <Force state="focus">
                <SidebarRow label="Release notes for 1.0.369" />
              </Force>
            </StateRow>
            <StateRow label="Disabled">
              <SidebarRow label="Archived on Mac mini" disabled />
            </StateRow>
          </div>
        </Stage>
      </Section>
      <Section
        title="Focus"
        note="Three constants. Each shows a ring only for keyboard focus; a text field shows it on click too, because browsers treat any focus in a field as visible. Never write your own ring."
      >
        <Stage>
          <SpecimenGrid minWidth="10rem">
            <Role
              name="Controls"
              token="FOCUS_RING_CLASS"
              use="Buttons, links, cards: anything with room around it. 2 px, 2 px outside."
            >
              <div className="flex h-16 items-center">
                <Force state="focus">
                  <Button variant="outline">Open in</Button>
                </Force>
              </div>
            </Role>
            <Role
              name="Tight places"
              token="INSET_FOCUS_RING_CLASS"
              use="Rows inside an overflow-hidden card and segments in a track, where an outside ring is clipped."
            >
              <div className="flex h-16 w-full items-center">
                <div className="w-full overflow-hidden rounded-xl border border-border">
                  <Force state="focus">
                    <button
                      type="button"
                      className={cn(
                        "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-foreground",
                        INSET_FOCUS_RING_CLASS,
                      )}
                    >
                      <Icon
                        name="Folder"
                        aria-hidden="true"
                        className="size-4"
                      />
                      src/auth
                    </button>
                  </Force>
                </div>
              </div>
            </Role>
            <Role
              name="Fields"
              token="FIELD_FOCUS_RING_CLASS"
              use="Text fields, text areas and select triggers. The border takes the ring color too."
            >
              <div className="flex h-16 items-center">
                <Force state="focus">
                  <Input
                    aria-label="Branch"
                    defaultValue="main"
                    className="w-32"
                  />
                </Force>
              </div>
            </Role>
          </SpecimenGrid>
        </Stage>
        <Facts
          columns={["Constant", "Classes"]}
          rows={[
            [<Token key="focus">FOCUS_RING_CLASS</Token>, FOCUS_RING_CLASS],
            [
              <Token key="inset">INSET_FOCUS_RING_CLASS</Token>,
              INSET_FOCUS_RING_CLASS,
            ],
            [
              <Token key="field">FIELD_FOCUS_RING_CLASS</Token>,
              FIELD_FOCUS_RING_CLASS,
            ],
          ]}
        />
      </Section>
      <Section
        title="Invalid"
        note="Set aria-invalid on the field and point aria-describedby at the message. Input, Textarea and SelectTrigger turn red through FIELD_INVALID_CLASS; Checkbox and Radio turn their border red. Write the message in text-destructive-text."
      >
        <Stage>
          <SpecimenGrid minWidth="8rem">
            <Specimen label="Invalid">
              <Input
                aria-label="Branch"
                defaultValue="fix login"
                aria-invalid="true"
              />
            </Specimen>
            <Specimen label="Invalid with focus">
              <Force state="focus">
                <Input
                  aria-label="Branch"
                  defaultValue="fix login"
                  aria-invalid="true"
                />
              </Force>
            </Specimen>
            <Specimen label="Checkbox">
              <Checkbox aria-label="Accept the license" aria-invalid="true" />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <Example title="Example" source={statesSource}>
          <InvalidFieldExample />
        </Example>
        <span className="text-xs text-muted-foreground">
          FIELD_INVALID_CLASS: {FIELD_INVALID_CLASS}
        </span>
      </Section>
      <Section
        title="Disabled"
        note="Use the disabled attribute. Controls drop to half opacity; buttons ignore the pointer and fields show a not-allowed cursor. When the reason is not obvious, say it next to the control."
      >
        <Stage>
          <SpecimenGrid minWidth="7rem">
            <Specimen label="Button">
              <Button disabled>Push</Button>
            </Specimen>
            <Specimen label="Field">
              <Input aria-label="Branch" defaultValue="main" disabled />
            </Specimen>
            <Specimen label="Checkbox">
              <Checkbox defaultChecked disabled aria-label="Run tests" />
            </Specimen>
            <Specimen label="Switch">
              <Switch
                checked={false}
                disabled
                aria-label="Show archived chats"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Drag target"
        note="While something is dragged over a place that takes it, that place shows bg-state-active and a stronger edge."
      >
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label="File drop zone, a file over it">
              <DraggingDropZone />
            </Specimen>
            <Specimen label="File drop zone at rest">
              <div className="w-full">
                <FileDropZone
                  file={null}
                  onFileSelect={() => undefined}
                  title="Drop a build log"
                />
              </div>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Increased contrast and forced colors"
        note="The theme answers both settings on its own. Chrome DevTools can emulate them under Rendering. State that only a fill shows disappears in forced colors, so give it a border, an outline, or one of the attributes named here."
      >
        <Facts
          columns={["Setting", "What changes"]}
          rows={[
            [
              "Increase contrast (prefers-contrast: more)",
              "Borders, seams and field outlines get stronger. Muted and subtle text move close to body text. Hover and pressed fills get stronger. Menus and window chrome turn solid. Segmented, navigation strip, tab and switch thumbs gain a 1 px outline in the input color. The window card edge and the selected sidebar row get a stronger edge.",
            ],
            [
              "Forced colors, such as Windows contrast themes",
              "Focus rings use Highlight and borders use CanvasText. Rows with data-highlighted or aria-selected fill with Highlight. Checked switches, checkboxes and radios, progress fills and selected thumbs fill with Highlight, so on and off still differ. Popovers, progress tracks, switches and sliders get a 1 px CanvasText outline.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

type MotionDurationName = keyof typeof MOTION_DURATION_MS;

const DURATION_USES: Record<MotionDurationName, string> = {
  stagger: "The step between items that arrive one by one.",
  sidebar: "Desktop left sidebar show and hide.",
  dismiss: "Menus, popovers, tooltips and Spotlight closing.",
  panel: "Desktop right panel show and hide.",
  floating: "Menus, selects, popovers, hover cards and tooltips opening.",
  toggle: "Switches, checkboxes, radio buttons and segmented controls.",
  fast: "Hover color, press, dialog exits and reduced-motion fades.",
  drawer: "The compact side panel shelf.",
  sheet: "Bottom sheets and compact dialog drawers.",
  expand:
    "Glance, composer panels, disclosure chevrons and inline panels opening.",
  collapse: "Composer panels and inline panels closing.",
  base: "Dialog entrances, press release and arrival fades.",
  slow: "Spotlight, morphs and larger reveals.",
  "voice-step": "Stagger between neighboring voice activity bars.",
  voice: "One cycle of the voice activity bars.",
};

const DURATION_NAMES = Object.keys(DURATION_USES) as MotionDurationName[];

const LONGEST_DURATION_MS = Math.max(...Object.values(MOTION_DURATION_MS));

function DurationRow({ name }: { name: MotionDurationName }) {
  const use = DURATION_USES[name];
  const [ref, ms] = useReading(readMilliseconds);
  const mirror = MOTION_DURATION_MS[name];

  return (
    <div className="grid grid-cols-[minmax(0,17rem)_minmax(0,1fr)] items-center gap-4 border-t border-border-hairline py-2.5 first:border-t-0 first:pt-0 last:pb-0 max-md:grid-cols-1 max-md:gap-1.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span
          ref={ref}
          data-token={`--motion-duration-${name}`}
          className="flex items-baseline gap-2"
        >
          <span className="text-sm font-medium text-foreground">{name}</span>
          <Reading>{ms === null ? "measuring" : `${ms} ms`}</Reading>
        </span>
        <Token>{`duration-(--motion-duration-${name})`}</Token>
        {ms !== null && ms !== mirror ? (
          <span className="text-xs text-destructive-text">
            MOTION_DURATION_MS.{name} says {mirror} ms.
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="h-1.5 w-full rounded-full bg-surface-recessed">
          <div
            className="h-full rounded-full bg-foreground"
            style={{
              width: `${((ms ?? 0) / LONGEST_DURATION_MS) * 100}%`,
            }}
          />
        </div>
        <span className="text-xs text-muted-foreground">{use}</span>
      </div>
    </div>
  );
}

const CURVES: readonly {
  name: MotionEaseName;
  utility: string;
  use: string;
}[] = [
  {
    name: "standard",
    utility: "the default",
    use: "Color, opacity, hover and focus; overlay entrances.",
  },
  {
    name: "out",
    utility: "ease-out",
    use: "New content arriving in place.",
  },
  {
    name: "in",
    utility: "ease-in",
    use: "Only exits that travel away along their axis.",
  },
  {
    name: "inOut",
    utility: "ease-in-out",
    use: "Loops and symmetric motion. Never reveals.",
  },
  {
    name: "smooth",
    utility: "ease-smooth",
    use: "Travel and layout: every expand, collapse and slide.",
  },
  {
    name: "snappy",
    utility: "ease-snappy",
    use: "Small controls only: press release, switch thumb, checkmark.",
  },
  {
    name: "sheet",
    utility: "ease-sheet",
    use: "Edge sheets and drawers, and settling after a drag.",
  },
];

function tokenOfEase(name: MotionEaseName): string {
  return MOTION_EASE[name].slice("var(".length, -1);
}

type CurvePoint = readonly [number, number];

/** Samples the computed curve so the plot cannot drift from the token. */
function curvePoints(value: string): CurvePoint[] | null {
  const bezier = /^cubic-bezier\(([^)]*)\)$/u.exec(value);

  if (bezier !== null) {
    const [x1 = 0, y1 = 0, x2 = 1, y2 = 1] = (bezier[1] ?? "")
      .split(",")
      .map(Number);

    return Array.from({ length: 41 }, (_, index) => {
      const t = index / 40;
      const u = 1 - t;

      return [
        3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t,
        3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t,
      ] as const;
    });
  }

  const linear = /^linear\((.*)\)$/su.exec(value);

  if (linear === null) return null;

  const stops = (linear[1] ?? "").split(",").map((part) => {
    const [output = "0", position] = part.trim().split(/\s+/u);

    return {
      y: Number(output),
      x: position === undefined ? null : Number.parseFloat(position) / 100,
    };
  });

  const placed = stops.map((stop, index) => {
    if (stop.x !== null) return stop.x;

    if (index === 0) return 0;

    if (index === stops.length - 1) return 1;

    return null;
  });

  return stops.map((stop, index) => {
    const known = placed[index];

    if (known !== null && known !== undefined) return [known, stop.y] as const;
    let before = index - 1;
    let after = index + 1;

    while (placed[before] === null) before -= 1;

    while (placed[after] === null) after += 1;

    const start = placed[before] ?? 0;
    const end = placed[after] ?? 1;

    return [
      start + ((end - start) * (index - before)) / (after - before),
      stop.y,
    ] as const;
  });
}

function readCurve(target: HTMLElement): CurvePoint[] | null {
  return curvePoints(readToken(target));
}

function CurvePlot({
  name,
  utility,
  use,
}: {
  name: MotionEaseName;
  utility: string;
  use: string;
}) {
  const [ref, points] = useReading(readCurve);
  const token = tokenOfEase(name);

  return (
    <Role
      name={name}
      token={`ease-(${token})`}
      use={`${use} Utility: ${utility}.`}
    >
      <div
        ref={ref}
        data-token={token}
        className="w-full rounded-xl bg-surface-recessed p-3"
      >
        <svg
          viewBox="-0.04 -0.14 1.08 1.24"
          className="h-24 w-full overflow-visible"
          preserveAspectRatio="none"
          role="img"
          aria-label={`The ${name} curve`}
        >
          <line
            x1="0"
            y1="1"
            x2="1"
            y2="1"
            className="stroke-border"
            vectorEffect="non-scaling-stroke"
          />
          <line
            x1="0"
            y1="0"
            x2="1"
            y2="0"
            className="stroke-border"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
          {points === null ? null : (
            <polyline
              points={points
                .map(([x, y]) => `${x.toFixed(4)},${(1 - y).toFixed(4)}`)
                .join(" ")}
              className="fill-none stroke-foreground"
              strokeWidth={1.5}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      </div>
    </Role>
  );
}

const TRACK_CURVES: readonly (readonly [MotionEaseName, string])[] = [
  ["standard", "ease-(--motion-ease-standard)"],
  ["out", "ease-(--motion-ease-out)"],
  ["in", "ease-(--motion-ease-in)"],
  ["inOut", "ease-(--motion-ease-in-out)"],
  ["smooth", "ease-(--motion-ease-smooth)"],
  ["snappy", "ease-(--motion-ease-snappy)"],
  ["sheet", "ease-(--motion-ease-sheet)"],
];

function MotionTrack({
  label,
  played,
  timingClass,
  duration = "slow",
}: {
  label: string;
  played: boolean;
  timingClass: string;
  duration?: MotionDurationName;
}) {
  return (
    <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-3">
      <span className="font-mono text-xs text-foreground">{label}</span>
      <div className="relative h-6 rounded-full bg-surface-recessed">
        <div
          style={{ transitionDuration: `var(--motion-duration-${duration})` }}
          className={cn(
            "absolute inset-y-1 right-5 left-1 transition-[translate] motion-reduce:transition-none",
            timingClass,
            played ? "translate-x-full" : "translate-x-0",
          )}
        >
          <div className="size-4 rounded-full bg-foreground" />
        </div>
      </div>
    </div>
  );
}

function MotionPlayground() {
  const [played, setPlayed] = useState(false);

  return (
    <Panel className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => setPlayed((value) => !value)}>
          {played ? "Play back" : "Play"}
        </Button>
        <span className="text-xs text-muted-foreground">
          Every dot travels the same distance. With Reduce Motion on, they jump.
        </span>
      </div>
      <div className="grid grid-cols-2 gap-8 max-lg:grid-cols-1">
        <div className="flex flex-col gap-2">
          <span className="text-xs text-muted-foreground">
            Curves, all over slow
          </span>
          {TRACK_CURVES.map(([name, easeClass]) => (
            <MotionTrack
              key={name}
              label={name}
              played={played}
              timingClass={easeClass}
            />
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-xs text-muted-foreground">
            Durations, all on smooth
          </span>
          {DURATION_NAMES.map((name) => (
            <MotionTrack
              key={name}
              label={name}
              played={played}
              duration={name}
              timingClass="ease-(--motion-ease-smooth)"
            />
          ))}
        </div>
      </div>
    </Panel>
  );
}

function RoleDemo({
  name,
  owner,
  does,
  children,
}: {
  name: string;
  owner: string;
  does: string;
  children: ReactNode;
}) {
  return (
    <Role name={name} token={owner} use={does}>
      <div className="flex h-24 w-full items-center justify-center rounded-xl bg-surface-recessed p-3">
        {children}
      </div>
    </Role>
  );
}

function ChevronDemo() {
  const [open, setOpen] = useState(false);

  return (
    <Button
      variant="ghost"
      size="sm"
      aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
    >
      <Icon
        name="ChevronRight"
        aria-hidden="true"
        className={cn(DISCLOSURE_CHEVRON_TRANSITION, open && "rotate-90")}
      />
      3 changed files
    </Button>
  );
}

function ExpandDemo() {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex w-full flex-col items-start gap-1">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? "Hide output" : "Show output"}
      </Button>
      <div className={getDisclosureRevealClass(open)}>
        <div className="min-h-0 overflow-hidden">
          <p className="px-2 font-mono text-xs text-muted-foreground">
            142 passed in 8.4 s
          </p>
        </div>
      </div>
    </div>
  );
}

function SwitchDemo() {
  const [checked, setChecked] = useState(true);

  return (
    <div className="flex items-center gap-4">
      <Switch
        checked={checked}
        onCheckedChange={setChecked}
        aria-label="Show archived chats"
      />
      <Checkbox
        checked={checked}
        onCheckedChange={(value) => setChecked(value === true)}
        aria-label="Run tests before push"
      />
    </div>
  );
}

function ReducedMotionStatus() {
  const reduced = usePrefersReducedMotion();

  return (
    <span className="text-xs text-muted-foreground">
      This browser has Reduce Motion {reduced ? "on" : "off"}.
    </span>
  );
}

export function Motion() {
  return (
    <CatalogPage id="motion">
      <Section
        title="Durations"
        note="The bars show live CSS values. Red text flags a difference from MOTION_DURATION_MS in JavaScript."
      >
        <Panel>
          <div className="flex flex-col">
            {DURATION_NAMES.map((name) => (
              <DurationRow key={name} name={name} />
            ))}
          </div>
        </Panel>
      </Section>
      <Section
        title="Hover delays"
        note="HOVER_DELAY_MS sets how long the pointer must stay on a trigger. Clicks and keyboard menu actions start immediately."
      >
        <Facts
          columns={["Trigger", "Wait", "After leaving"]}
          rows={[
            [
              "Preview or hover card",
              `${HOVER_DELAY_MS.preview} ms`,
              `Stays open for ${HOVER_DELAY_MS.close} ms to let the pointer reach the content.`,
            ],
            [
              "Task Manager touch",
              `${HOVER_DELAY_MS.longPress} ms`,
              "Hold the button to preview usage.",
            ],
            [
              "Chip hint",
              `${HOVER_DELAY_MS.hint} ms`,
              "Preview a sidebar chip.",
            ],
            [
              "Navigation menu",
              `${HOVER_DELAY_MS.navigation} ms`,
              `Skips the wait for ${HOVER_DELAY_MS.navigationSkip} ms.`,
            ],
            [
              "Tooltip",
              `${HOVER_DELAY_MS.tooltip} ms`,
              `Skips the wait for ${HOVER_DELAY_MS.tooltipSkip} ms.`,
            ],
          ]}
        />
      </Section>
      <Section
        title="Curves"
        note="Plotted from the computed tokens: time runs left to right, progress bottom to top, and the dashed line is the end point. Springs for travel, curves for fades."
      >
        <Panel>
          <SpecimenGrid minWidth="14rem">
            {CURVES.map((curve) => (
              <CurvePlot key={curve.name} {...curve} />
            ))}
          </SpecimenGrid>
        </Panel>
      </Section>
      <Section title="Try them">
        <MotionPlayground />
      </Section>
      <Section
        title="Roles"
        note="Use the owner named under each one. These run live: press, toggle and open them."
      >
        <Panel>
          <SpecimenGrid minWidth="16rem">
            <RoleDemo
              name="Press"
              owner="CONTROL_PRESS_FEEDBACK"
              does="Mouse: darkens at once. Touch: scales to 0.97 and springs back on snappy."
            >
              <button
                type="button"
                className={cn(
                  "rounded-md bg-state-hover px-3 py-1.5 text-sm text-foreground hover:bg-state-active",
                  CONTROL_PRESS_TRANSITION,
                  CONTROL_PRESS_FEEDBACK,
                  FOCUS_RING_CLASS,
                )}
              >
                Press and hold
              </button>
            </RoleDemo>
            <RoleDemo
              name="Hover"
              owner="CONTROL_HOVER_TRANSITION"
              does="Color only, over fast. List rows use LIST_HOVER_TRANSITION and change at once."
            >
              <span
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm text-foreground hover:bg-state-hover",
                  CONTROL_HOVER_TRANSITION,
                )}
              >
                Point at me
              </span>
            </RoleDemo>
            <RoleDemo
              name="Small controls"
              owner="Switch, Checkbox"
              does="The thumb and mark use the toggle duration and snappy curve."
            >
              <SwitchDemo />
            </RoleDemo>
            <RoleDemo
              name="Chevron"
              owner="DISCLOSURE_CHEVRON_TRANSITION"
              does="One chevron rotates with the panel opening timing and smooth curve."
            >
              <ChevronDemo />
            </RoleDemo>
            <RoleDemo
              name="Expand and collapse"
              owner="getDisclosureRevealClass"
              does="The smooth curve uses expand to open and collapse to close."
            >
              <ExpandDemo />
            </RoleDemo>
            <RoleDemo
              name="Sliding indicator"
              owner="SEGMENTED_INDICATOR_TRANSITION"
              does="The indicator slides between segments with the toggle duration and smooth curve."
            >
              <PanelSwitch />
            </RoleDemo>
            <RoleDemo
              name="Clickable card"
              owner="CARD_LIFT_CLASS"
              does="Lifts 1 px and fades in shadow-card-hover over base. Never on list rows."
            >
              <Card variant="interactive" asChild>
                <button type="button" className="px-3 py-2 text-left text-sm">
                  New worktree
                </button>
              </Card>
            </RoleDemo>
          </SpecimenGrid>
        </Panel>
        <Facts
          columns={["Overlay", "Owner", "In", "Out"]}
          rows={[
            [
              "Menus and selects",
              <Token key="menu">FLOATING_MENU_MOTION</Token>,
              "Move 4 px from the trigger and scale from 0.97 over floating",
              "Fade over dismiss",
            ],
            [
              "Popovers and hover cards",
              <Token key="popover">FLOATING_POPOVER_MOTION</Token>,
              "Same as menus",
              "Fade over dismiss",
            ],
            [
              "Tooltips",
              <Token key="tooltip">TOOLTIP_MOTION</Token>,
              "Same as menus after the hover delay. Keyboard focus is instant.",
              "Fade over dismiss",
            ],
            [
              "Context menus",
              <Token key="context">FLOATING_FADE_MOTION</Token>,
              "Appear in place with no travel",
              "Fade over dismiss",
            ],
            [
              "Dialogs",
              <Token key="dialog">MODAL_CONTENT_MOTION</Token>,
              "Scrim fades; content fades and scales from 0.95, over base",
              "Fade and scale to 0.95, over fast",
            ],
            [
              "Sheets",
              <Token key="sheet">Sheet</Token>,
              "Slides from its edge over sheet, on the sheet curve",
              "The same, reversed",
            ],
          ]}
        />
      </Section>
      <Section title="Where nothing moves and Reduce Motion">
        <Panel className="grid grid-cols-2 gap-8 max-md:grid-cols-1">
          <BulletList
            title="Never animates"
            items={[
              "First paint, history loads and switching chats.",
              "List and menu hover, selection and keyboard movement in a list.",
              "Archiving, shelving, Undo and status changes of a chat.",
              "Anything per keystroke or per streamed token, live counters and timers. The fading tail of a streamed reply is the one exception.",
              "Errors and validation messages: they appear at once.",
              "Width, padding and margin of the sidebar, panels and split panes: they snap.",
              "Blur, depth and color cycling.",
            ]}
          />
          <BulletList
            title="With Reduce Motion on"
            items={[
              "animate-in and animate-out keep only their fade, so do not add motion-reduce:animate-none to them.",
              "Expand and collapse snap their size and keep the fade.",
              "The snappy curve becomes smooth, so nothing overshoots.",
              "Loops stop with a still fallback. Spinners keep spinning, because a frozen spinner looks like a hang.",
              "In JavaScript, read it with prefersReducedMotion() or usePrefersReducedMotion(), and skip timers tied to an animation.",
              <ReducedMotionStatus key="status" />,
            ]}
          />
        </Panel>
      </Section>
    </CatalogPage>
  );
}
